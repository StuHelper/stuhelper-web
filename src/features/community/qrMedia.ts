import { sanitizeQrPayload } from '@stuhelper/sdk/community'
import jsQR from 'jsqr'
import QRCode from 'qrcode'
import { ApiError } from '../../shared/api/errors'

export { sanitizeQrPayload }

export const MAX_BOYA_RAW_FILE_BYTES = 25 * 1024 * 1024
export const MAX_BOYA_PASSTHROUGH_BYTES = 250 * 1024
export const MAX_BOYA_SERVER_DECODE_BYTES = 1900 * 1024
export const MAX_BOYA_DECODE_SIDE = 2560
export const MAX_BOYA_IMAGE_SIDE = 1280
export const BOYA_JPEG_QUALITY = 0.86
export const BOYA_SERVER_DECODE_JPEG_QUALITY = 0.88

export type BoyaProcessedAttachment =
  | { kind: 'qr'; qrPayload: string }
  | { kind: 'image'; file: File; previewUrl: string }

export interface ProcessBoyaAttachmentOptions {
  signal?: AbortSignal
  serverDecode?: (image: Blob, signal?: AbortSignal) => Promise<string | null>
}

interface BarcodeDetectorHit {
  rawValue?: string
}

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<BarcodeDetectorHit[]>
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike

export function decodeQrFromImageData(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): string | null {
  if (!width || !height || data.length < width * height * 4) return null
  const hit = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' })
  return hit?.data ? sanitizeQrPayload(hit.data) : null
}

export function shouldPassThroughImage(sizeBytes: number, width: number, height: number): boolean {
  return sizeBytes <= MAX_BOYA_PASSTHROUGH_BYTES && Math.max(width, height) <= MAX_BOYA_IMAGE_SIDE
}

export function computeTargetDimensions(
  width: number,
  height: number,
  maxSide = MAX_BOYA_IMAGE_SIDE,
): { width: number; height: number } {
  if (!width || !height) return { width: maxSide, height: maxSide }
  const longest = Math.max(width, height)
  if (longest <= maxSide) return { width, height }
  const ratio = maxSide / longest
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  }
}

export async function renderQrDataUrl(payload: string): Promise<string> {
  const clean = sanitizeQrPayload(payload)
  if (!clean) throw new Error('Invalid QR payload')
  return QRCode.toDataURL(clean, {
    width: 320,
    margin: 2,
    errorCorrectionLevel: 'M',
  })
}

interface PendingWorkerDecode {
  resolve: (result: string | null) => void
  reject: (error: unknown) => void
  fallback: () => void
}

let decodeWorker: Worker | null = null
let workerSeq = 0
const workerPending = new Map<number, PendingWorkerDecode>()

function getDecodeWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null
  if (decodeWorker) return decodeWorker
  try {
    // Same-origin ESM module worker (satisfies script-src 'self' CSP without blob: URLs).
    const w = new Worker(new URL('./qrDecode.worker.ts', import.meta.url), { type: 'module' })
    w.addEventListener('message', (event: MessageEvent<{ id: number; data: string | null }>) => {
      const entry = workerPending.get(event.data.id)
      if (!entry) return
      workerPending.delete(event.data.id)
      entry.resolve(event.data.data ? sanitizeQrPayload(event.data.data) : null)
    })
    w.addEventListener('error', () => {
      const pending = Array.from(workerPending.values())
      workerPending.clear()
      w.terminate()
      if (decodeWorker === w) decodeWorker = null
      for (const entry of pending) entry.fallback()
    })
    decodeWorker = w
    return w
  } catch {
    return null
  }
}

export async function decodeQrAsync(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted) throw new ApiError('cancelled')
  const w = getDecodeWorker()
  if (!w) {
    return decodeQrFromImageData(data, width, height)
  }
  const id = ++workerSeq
  const copy = new Uint8ClampedArray(data)
  return new Promise<string | null>((resolve, reject) => {
    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      workerPending.delete(id)
    }
    const finishResolve = (result: string | null) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }
    const finishReject = (err: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }
    const runFallback = () => {
      if (settled) return
      if (signal?.aborted) {
        finishReject(new ApiError('cancelled'))
        return
      }
      finishResolve(decodeQrFromImageData(data, width, height))
    }
    const onAbort = () => {
      finishReject(new ApiError('cancelled'))
    }
    const timer = setTimeout(() => {
      if (settled) return
      const others = Array.from(workerPending.entries()).filter(([pendingId]) => pendingId !== id)
      workerPending.clear()
      w.terminate()
      if (decodeWorker === w) decodeWorker = null
      runFallback()
      for (const [, other] of others) {
        other.fallback()
      }
    }, 8000)
    signal?.addEventListener('abort', onAbort, { once: true })
    workerPending.set(id, {
      resolve: finishResolve,
      reject: finishReject,
      fallback: runFallback,
    })
    try {
      w.postMessage({ id, buffer: copy.buffer, width, height }, [copy.buffer])
    } catch {
      const others = Array.from(workerPending.entries()).filter(([pendingId]) => pendingId !== id)
      workerPending.clear()
      w.terminate()
      if (decodeWorker === w) decodeWorker = null
      runFallback()
      for (const [, other] of others) {
        other.fallback()
      }
    }
  })
}

async function tryNativeBarcodeDetector(bitmap: ImageBitmap | HTMLImageElement): Promise<string | null> {
  const Ctor = (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector
  if (!Ctor) return null
  try {
    const detector = new Ctor({ formats: ['qr_code'] })
    const hits = await detector.detect(bitmap)
    for (const hit of hits) {
      if (!hit.rawValue) continue
      const safe = sanitizeQrPayload(hit.rawValue)
      if (safe) return safe
    }
  } catch {
    return null
  }
  return null
}

async function loadImageElement(file: File): Promise<{ img: HTMLImageElement; revoke: () => void }> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('Failed to decode image'))
      el.src = url
    })
    return { img, revoke: () => URL.revokeObjectURL(url) }
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }
}

async function loadBoundedSource(file: File, maxSide = MAX_BOYA_DECODE_SIDE): Promise<{
  source: ImageBitmap | HTMLImageElement
  width: number
  height: number
  release: () => void
}> {
  if (typeof createImageBitmap === 'function') {
    try {
      const probe = await createImageBitmap(file)
      const longest = Math.max(probe.width, probe.height)
      if (longest <= maxSide) {
        return {
          source: probe,
          width: probe.width,
          height: probe.height,
          release: () => probe.close(),
        }
      }
      const dims = computeTargetDimensions(probe.width, probe.height, maxSide)
      probe.close()
      const scaled = await createImageBitmap(file, {
        resizeWidth: dims.width,
        resizeHeight: dims.height,
        resizeQuality: 'high',
      })
      return {
        source: scaled,
        width: scaled.width,
        height: scaled.height,
        release: () => scaled.close(),
      }
    } catch {
      // Fall back to HTMLImageElement if createImageBitmap rejects or lacks resize options.
    }
  }
  const { img, revoke } = await loadImageElement(file)
  return {
    source: img,
    width: img.naturalWidth || img.width,
    height: img.naturalHeight || img.height,
    release: revoke,
  }
}

async function tryJsQrScaled(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxSide: number,
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted) throw new ApiError('cancelled')
  const dims = computeTargetDimensions(srcWidth, srcHeight, maxSide)
  const canvas = document.createElement('canvas')
  canvas.width = dims.width
  canvas.height = dims.height
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    ctx.drawImage(source, 0, 0, dims.width, dims.height)
    const imgData = ctx.getImageData(0, 0, dims.width, dims.height)
    return await decodeQrAsync(imgData.data, dims.width, dims.height, signal)
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

async function exportScaledJpeg(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxSide: number,
  quality: number,
): Promise<Blob | null> {
  const dims = computeTargetDimensions(srcWidth, srcHeight, maxSide)
  const canvas = document.createElement('canvas')
  canvas.width = dims.width
  canvas.height = dims.height
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, dims.width, dims.height)
    ctx.drawImage(source, 0, 0, dims.width, dims.height)
    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', quality)
    })
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

async function compressFallbackImage(
  source: CanvasImageSource,
  original: File,
  srcWidth: number,
  srcHeight: number,
): Promise<File> {
  if (shouldPassThroughImage(original.size, srcWidth, srcHeight)) {
    return original
  }
  const blob = await exportScaledJpeg(source, srcWidth, srcHeight, MAX_BOYA_IMAGE_SIDE, BOYA_JPEG_QUALITY)
  if (!blob || blob.size >= original.size) return original
  const nextName = original.name.replace(/\.[^.]+$/, '') || 'boya-attachment'
  return new File([blob], `${nextName}.jpg`, { type: 'image/jpeg', lastModified: Date.now() })
}

export async function prepareFallbackImageOnly(
  file: File,
): Promise<Extract<BoyaProcessedAttachment, { kind: 'image' }>> {
  if (file.size > MAX_BOYA_RAW_FILE_BYTES) {
    throw new ApiError('capacity_exceeded')
  }
  const { source, width, height, release } = await loadBoundedSource(file, MAX_BOYA_IMAGE_SIDE)
  try {
    const compressed = await compressFallbackImage(source, file, width, height)
    return {
      kind: 'image',
      file: compressed,
      previewUrl: URL.createObjectURL(compressed),
    }
  } finally {
    release()
  }
}

export async function processBoyaAttachment(
  file: File,
  options?: ProcessBoyaAttachmentOptions,
): Promise<BoyaProcessedAttachment> {
  if (options?.signal?.aborted) {
    throw new ApiError('cancelled')
  }
  if (file.size > MAX_BOYA_RAW_FILE_BYTES) {
    throw new ApiError('capacity_exceeded')
  }
  const { source, width, height, release } = await loadBoundedSource(file, MAX_BOYA_DECODE_SIDE)
  try {
    if (options?.signal?.aborted) throw new ApiError('cancelled')
    const nativeHit = await tryNativeBarcodeDetector(source)
    if (nativeHit) return { kind: 'qr', qrPayload: nativeHit }

    const directHit = await tryJsQrScaled(source, width, height, Math.min(Math.max(width, height), 1600), options?.signal)
    if (directHit) return { kind: 'qr', qrPayload: directHit }

    if (Math.max(width, height) > 900) {
      const compactHit = await tryJsQrScaled(source, width, height, 900, options?.signal)
      if (compactHit) return { kind: 'qr', qrPayload: compactHit }
    }

    if (options?.signal?.aborted) throw new ApiError('cancelled')
    const compressed = await compressFallbackImage(source, file, width, height)
    if (options?.signal?.aborted) throw new ApiError('cancelled')
    if (options?.serverDecode) {
      try {
        let candidate: Blob = file.size > 0 && file.size <= MAX_BOYA_SERVER_DECODE_BYTES ? file : compressed
        // For >1.9 MiB original photos, send a higher-res (up to 2560px) JPEG under 2 MiB to preserve small QR details.
        if (file.size > MAX_BOYA_SERVER_DECODE_BYTES) {
          const highRes = await exportScaledJpeg(source, width, height, MAX_BOYA_DECODE_SIDE, BOYA_SERVER_DECODE_JPEG_QUALITY)
          if (highRes && highRes.size > 0 && highRes.size <= 2 * 1024 * 1024) {
            candidate = highRes
          }
        }
        if (options.signal?.aborted) throw new ApiError('cancelled')
        if (candidate.size > 0 && candidate.size <= 2 * 1024 * 1024) {
          const decoded = await options.serverDecode(candidate, options.signal)
          if (options.signal?.aborted) throw new ApiError('cancelled')
          const clean = decoded ? sanitizeQrPayload(decoded) : null
          if (clean) return { kind: 'qr', qrPayload: clean }
        }
      } catch (err) {
        if (options.signal?.aborted || (err instanceof ApiError && err.code === 'cancelled')) {
          throw new ApiError('cancelled')
        }
        // Server decode is best-effort; fall back to uploading the compressed image.
      }
    }

    if (options?.signal?.aborted) throw new ApiError('cancelled')
    return {
      kind: 'image',
      file: compressed,
      previewUrl: URL.createObjectURL(compressed),
    }
  } finally {
    release()
  }
}
