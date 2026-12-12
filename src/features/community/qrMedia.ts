import jsQR from 'jsqr'
import QRCode from 'qrcode'

export const MAX_BOYA_PASSTHROUGH_BYTES = 250 * 1024
export const MAX_BOYA_SERVER_DECODE_BYTES = 1900 * 1024
export const MAX_BOYA_IMAGE_SIDE = 1280
export const BOYA_JPEG_QUALITY = 0.86

export type BoyaProcessedAttachment =
  | { kind: 'qr'; qrPayload: string }
  | { kind: 'image'; file: File; previewUrl: string }

export interface ProcessBoyaAttachmentOptions {
  serverDecode?: (image: Blob) => Promise<string | null>
}

interface BarcodeDetectorHit {
  rawValue?: string
}

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<BarcodeDetectorHit[]>
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike

export function sanitizeQrPayload(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048) return null
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return null
  }
  const lower = trimmed.toLowerCase()
  if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('vbscript:')) {
    return null
  }
  return trimmed
}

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

function tryJsQrScaled(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxSide: number,
): string | null {
  const dims = computeTargetDimensions(srcWidth, srcHeight, maxSide)
  const canvas = document.createElement('canvas')
  canvas.width = dims.width
  canvas.height = dims.height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(source, 0, 0, dims.width, dims.height)
  const imgData = ctx.getImageData(0, 0, dims.width, dims.height)
  return decodeQrFromImageData(imgData.data, dims.width, dims.height)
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
  const dims = computeTargetDimensions(srcWidth, srcHeight, MAX_BOYA_IMAGE_SIDE)
  const canvas = document.createElement('canvas')
  canvas.width = dims.width
  canvas.height = dims.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return original
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, dims.width, dims.height)
  ctx.drawImage(source, 0, 0, dims.width, dims.height)
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/jpeg', BOYA_JPEG_QUALITY)
  })
  if (!blob || blob.size >= original.size) return original
  const nextName = original.name.replace(/\.[^.]+$/, '') || 'boya-attachment'
  return new File([blob], `${nextName}.jpg`, { type: 'image/jpeg', lastModified: Date.now() })
}

export async function prepareFallbackImageOnly(
  file: File,
): Promise<Extract<BoyaProcessedAttachment, { kind: 'image' }>> {
  const { img, revoke } = await loadImageElement(file)
  try {
    const width = img.naturalWidth || img.width
    const height = img.naturalHeight || img.height
    const compressed = await compressFallbackImage(img, file, width, height)
    return {
      kind: 'image',
      file: compressed,
      previewUrl: URL.createObjectURL(compressed),
    }
  } finally {
    revoke()
  }
}

export async function processBoyaAttachment(
  file: File,
  options?: ProcessBoyaAttachmentOptions,
): Promise<BoyaProcessedAttachment> {
  const { img, revoke } = await loadImageElement(file)
  try {
    const width = img.naturalWidth || img.width
    const height = img.naturalHeight || img.height
    const nativeHit = await tryNativeBarcodeDetector(img)
    if (nativeHit) return { kind: 'qr', qrPayload: nativeHit }

    const directHit = tryJsQrScaled(img, width, height, Math.min(Math.max(width, height), 1600))
    if (directHit) return { kind: 'qr', qrPayload: directHit }

    if (Math.max(width, height) > 900) {
      const compactHit = tryJsQrScaled(img, width, height, 900)
      if (compactHit) return { kind: 'qr', qrPayload: compactHit }
    }

    const compressed = await compressFallbackImage(img, file, width, height)
    if (options?.serverDecode) {
      try {
        const candidate: Blob = file.size > 0 && file.size <= MAX_BOYA_SERVER_DECODE_BYTES ? file : compressed
        if (candidate.size > 0 && candidate.size <= 2 * 1024 * 1024) {
          const decoded = await options.serverDecode(candidate)
          const clean = decoded ? sanitizeQrPayload(decoded) : null
          if (clean) return { kind: 'qr', qrPayload: clean }
        }
      } catch {
        // Ignore transient decode failures and fall back to image upload.
      }
    }

    return {
      kind: 'image',
      file: compressed,
      previewUrl: URL.createObjectURL(compressed),
    }
  } finally {
    revoke()
  }
}
