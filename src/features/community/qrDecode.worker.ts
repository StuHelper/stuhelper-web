import jsQR from 'jsqr'

interface DecodeRequest {
  id: number
  buffer: ArrayBuffer
  width: number
  height: number
}

interface DecodeResponse {
  id: number
  data: string | null
}

self.addEventListener('message', (event: MessageEvent<DecodeRequest>) => {
  const { id, buffer, width, height } = event.data
  let data: string | null = null
  try {
    if (width > 0 && height > 0 && buffer.byteLength >= width * height * 4) {
      const clamped = new Uint8ClampedArray(buffer)
      const hit = jsQR(clamped, width, height, { inversionAttempts: 'attemptBoth' })
      data = hit?.data ?? null
    }
  } catch {
    data = null
  }
  const response: DecodeResponse = { id, data }
  self.postMessage(response)
})
