import { afterEach, describe, expect, it, vi } from 'vitest'
import QRCode from 'qrcode'
import {
  processBoyaAttachment,
  MAX_BOYA_RAW_FILE_BYTES,
  computeTargetDimensions,
  decodeQrAsync,
  renderQrDataUrl,
  sanitizeQrPayload,
  shouldPassThroughImage,
} from './qrMedia'

function renderQrRgba(payload: string) {
  const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' })
  const modules = qr.modules
  const scale = 6
  const margin = 4
  const size = (modules.size + margin * 2) * scale
  const rgba = new Uint8ClampedArray(size * size * 4)
  rgba.fill(255)
  for (let row = 0; row < modules.size; row += 1) {
    for (let col = 0; col < modules.size; col += 1) {
      if (!modules.get(row, col)) continue
      const x0 = (col + margin) * scale
      const y0 = (row + margin) * scale
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const idx = ((y0 + dy) * size + (x0 + dx)) * 4
          rgba[idx] = 0
          rgba[idx + 1] = 0
          rgba[idx + 2] = 0
          rgba[idx + 3] = 255
        }
      }
    }
  }
  return { rgba, size }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Boya QR media helper', () => {
  it('sanitizes QR payloads and rejects control chars or dangerous schemes', () => {
    expect(sanitizeQrPayload('  https://boya.buaa.edu.cn/check-in?id=101  ')).toBe('https://boya.buaa.edu.cn/check-in?id=101')
    expect(sanitizeQrPayload('')).toBeNull()
    expect(sanitizeQrPayload('javascript:alert(1)')).toBeNull()
    expect(sanitizeQrPayload('  JaVaScRiPt:alert(1)')).toBeNull()
    expect(sanitizeQrPayload('data:text/html,hi')).toBeNull()
    expect(sanitizeQrPayload('vbscript:msgbox(1)')).toBeNull()
    expect(sanitizeQrPayload('line1\nline2')).toBeNull()
    expect(sanitizeQrPayload('a'.repeat(2049))).toBeNull()
    // C1 control characters and lone surrogates are rejected
    expect(sanitizeQrPayload('https://boya.buaa.edu.cn/\u0085check')).toBeNull()
    expect(sanitizeQrPayload('https://boya.buaa.edu.cn/\u009fcheck')).toBeNull()
    expect(sanitizeQrPayload('bad\ud800surrogate')).toBeNull()
    expect(sanitizeQrPayload('bad\udfffsurrogate')).toBeNull()
    // UTF-8 byte length <= 2048 enforced even when UTF-16 code unit length < 2048
    expect(sanitizeQrPayload('字'.repeat(682))).toBe('字'.repeat(682))
    expect(sanitizeQrPayload('字'.repeat(683))).toBeNull()
  })

  it('decodes a generated QR matrix in the worker without uploading an image', async () => {
    const payload = 'https://boya.example.edu.cn/sign?course=boya-1&stage=check_in'
    const { rgba, size } = renderQrRgba(payload)
    const worker = Object.assign(new EventTarget(), { postMessage: vi.fn() })
    vi.stubGlobal('self', worker)
    await import('./qrDecode.worker')
    worker.dispatchEvent(new MessageEvent('message', { data: { id: 3, buffer: rgba.buffer, width: size, height: size } }))
    expect(worker.postMessage).toHaveBeenCalledWith({ id: 3, data: payload })
  })

  it('renders crisp QR data URL for client display', async () => {
    const url = await renderQrDataUrl('https://boya.example.edu.cn/sign?course=boya-1')
    expect(url.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('skips recompression for crisp small screenshots and scales large photos safely', () => {
    expect(shouldPassThroughImage(180 * 1024, 1080, 1080)).toBe(true)
    expect(shouldPassThroughImage(280 * 1024, 1080, 1080)).toBe(false)
    expect(shouldPassThroughImage(180 * 1024, 1600, 1200)).toBe(false)
    expect(computeTargetDimensions(4000, 3000, 1280)).toEqual({ width: 1280, height: 960 })
    expect(computeTargetDimensions(960, 720, 1280)).toEqual({ width: 960, height: 720 })
  })
})

it('rejects oversized uploads before using a decoder', async () => {
  await expect(processBoyaAttachment({ size: MAX_BOYA_RAW_FILE_BYTES + 1 } as File))
    .rejects.toMatchObject({ code: 'capacity_exceeded' })
})

it('rejects all hung QR worker requests after 8s and allows a fresh worker retry', async () => {
  vi.useFakeTimers()
  const payload = 'https://boya.example.edu.cn/sign?course=boya-timeout&stage=check_in'
  const { rgba, size } = renderQrRgba(payload)

  const createdWorkers: Array<{ terminate: ReturnType<typeof vi.fn>; postMessage: ReturnType<typeof vi.fn> }> = []
  class HangingWorker {
    terminate = vi.fn()
    postMessage = vi.fn()
    addEventListener = vi.fn()
    constructor() {
      createdWorkers.push(this)
    }
  }
  vi.stubGlobal('Worker', HangingWorker)

  const firstPromise = decodeQrAsync(rgba, size, size)
  const secondPromise = decodeQrAsync(new Uint8ClampedArray(16), 2, 2)
  expect(createdWorkers).toHaveLength(1)
  expect(createdWorkers[0]!.postMessage).toHaveBeenCalledTimes(2)

  const results = Promise.allSettled([firstPromise, secondPromise])
  await vi.advanceTimersByTimeAsync(8000)
  expect(await results).toEqual(Array(2).fill({ status: 'rejected', reason: expect.objectContaining({ code: 'timeout' }) }))
  expect(createdWorkers[0]!.terminate).toHaveBeenCalledTimes(1)

  // Next decode creates a fresh Worker because decodeWorker was reset to null.
  const thirdPromise = decodeQrAsync(rgba, size, size)
  expect(createdWorkers).toHaveLength(2)
  const failure = expect(thirdPromise).rejects.toMatchObject({ code: 'timeout' })
  await vi.advanceTimersByTimeAsync(8000)
  await failure
  expect(createdWorkers[1]!.terminate).toHaveBeenCalledTimes(1)
})

it('skips local decode when Worker creation or postMessage throws', async () => {
  const payload = 'https://boya.example.edu.cn/sign?course=boya-fallback'
  const { rgba, size } = renderQrRgba(payload)

  vi.stubGlobal('Worker', function FailingCtor() {
    throw new Error('CSP blocked')
  })
  await expect(decodeQrAsync(rgba, size, size)).resolves.toBeNull()

  const terminate = vi.fn()
  class ThrowingPostWorker {
    terminate = terminate
    addEventListener = vi.fn()
    postMessage() {
      throw new Error('clone failed')
    }
  }
  vi.stubGlobal('Worker', ThrowingPostWorker)
  await expect(decodeQrAsync(rgba, size, size)).resolves.toBeNull()
  expect(terminate).toHaveBeenCalledTimes(1)
})

it('respects AbortSignal cancellation in decodeQrAsync and processBoyaAttachment', async () => {
  const { rgba, size } = renderQrRgba('https://boya.example.edu.cn/sign?course=abort')
  const preAborted = new AbortController()
  preAborted.abort()
  await expect(decodeQrAsync(rgba, size, size, preAborted.signal)).rejects.toMatchObject({ code: 'cancelled' })
  await expect(processBoyaAttachment(new File(['x'], 'a.png', { type: 'image/png' }), { signal: preAborted.signal }))
    .rejects.toMatchObject({ code: 'cancelled' })

  class SlowWorker {
    terminate = vi.fn()
    postMessage = vi.fn()
    addEventListener = vi.fn()
  }
  vi.stubGlobal('Worker', SlowWorker)
  const controller = new AbortController()
  const pending = decodeQrAsync(rgba, size, size, controller.signal)
  controller.abort()
  await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
})
