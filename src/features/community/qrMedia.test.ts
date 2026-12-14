import { describe, expect, it } from 'vitest'
import QRCode from 'qrcode'
import {
  processBoyaAttachment,
  MAX_BOYA_RAW_FILE_BYTES,
  computeTargetDimensions,
  decodeQrFromImageData,
  renderQrDataUrl,
  sanitizeQrPayload,
  shouldPassThroughImage,
} from './qrMedia'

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
  })

  it('decodes a generated QR matrix back to exact payload without uploading an image', () => {
    const payload = 'https://boya.example.edu.cn/sign?course=boya-1&stage=check_in'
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
    expect(decodeQrFromImageData(rgba, size, size)).toBe(payload)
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
