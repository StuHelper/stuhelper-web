// Community review reads ask for review text in encoding v1 (Reviews OpenAPI 0.15.0), so the
// network panel shows title and body as unreadable base64url. The server applies it after its
// own identity, access and reading-restriction checks; this only discourages casual copying.
//
// Each field is XORed with an xorshift128 keystream seeded by the response nonce, mixed with an
// FNV-1a hash of `${id}:${role}`. XOR is symmetric, so the demo server encodes with the same code.

export const textEncodingHeader = 'X-Review-Text-Encoding'
export const textEncodingVersion = 'v1'

type Role = 'title' | 'body' | 'append'

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new TypeError('invalid base64url')
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const utf8 = new TextEncoder()
const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function seedOf(nonce: string) {
  const seed = fromBase64Url(nonce)
  if (seed.length !== 16) throw new TypeError('invalid nonce')
  const view = new DataView(seed.buffer)
  return [view.getUint32(0, true), view.getUint32(4, true), view.getUint32(8, true), view.getUint32(12, true)] as const
}

/** XOR `data` in place with the keystream of one field. */
function mask(data: Uint8Array, seed: readonly [number, number, number, number], id: string, role: Role) {
  let hash = 2166136261
  for (const byte of utf8.encode(`${id}:${role}`)) hash = Math.imul(hash ^ byte, 16777619) >>> 0
  let [x, y, z, w] = seed
  w = (w ^ hash) >>> 0
  if ((x | y | z | w) === 0) x = 1
  for (let offset = 0; offset < data.length; offset += 4) {
    const t = (x ^ (x << 11)) >>> 0
    x = y
    y = z
    z = w
    w = (w ^ (w >>> 19) ^ t ^ (t >>> 8)) >>> 0
    for (let j = 0; j < 4 && offset + j < data.length; j++) data[offset + j]! ^= (w >>> (8 * j)) & 255
  }
}

export function decodeField(encoded: string, nonce: string, id: string, role: Role): string {
  const data = fromBase64Url(encoded)
  mask(data, seedOf(nonce), id, role)
  return strictUtf8.decode(data)
}

export function encodeField(text: string, nonce: string, id: string, role: Role): string {
  const data = utf8.encode(text)
  mask(data, seedOf(nonce), id, role)
  return toBase64Url(data)
}

type Field = (value: string, id: string, role: Role) => string
type Entry = { id?: unknown; title?: unknown; body?: unknown; appends?: unknown; reply_preview?: unknown }

// Apply `field` to the title and body of one review or reply, its appends and its reply preview.
// Shapes the contract does not expect are left for the response validator to reject.
function mapEntry(entry: unknown, field: Field): unknown {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
  const source = entry as Entry
  const out: Record<string, unknown> = { ...source }
  const id = source.id
  if (typeof id === 'string') {
    if (typeof source.title === 'string') out.title = field(source.title, id, 'title')
    if (typeof source.body === 'string') out.body = field(source.body, id, 'body')
  }
  if (Array.isArray(source.appends)) {
    out.appends = source.appends.map((item: unknown) => {
      if (!item || typeof item !== 'object') return item
      const append = item as { id?: unknown; body?: unknown }
      return typeof append.id === 'string' && typeof append.body === 'string' ? { ...append, body: field(append.body, append.id, 'append') } : item
    })
  }
  if (Array.isArray(source.reply_preview)) out.reply_preview = source.reply_preview.map((item: unknown) => mapEntry(item, field))
  return out
}

function mapResponse(value: unknown, field: Field): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const root = value as { items?: unknown }
  if (Array.isArray(root.items)) return { ...root, items: root.items.map((item: unknown) => mapEntry(item, field)) }
  return mapEntry(value, field)
}

/**
 * Turn an encoded review page or detail back into the plaintext shape the existing validators
 * accept. A response without the root marker is used as it is (an older Backend). An unknown
 * marker or an undecodable field throws, which the HTTP layer reports as `incompatible`.
 */
export function decodeReviewResponse(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('text_encoding' in value || 'nonce' in value)) return value
  const { text_encoding: encoding, nonce, ...rest } = value as { text_encoding?: unknown; nonce?: unknown }
  if (encoding !== textEncodingVersion || typeof nonce !== 'string') throw new TypeError('unsupported review text encoding')
  seedOf(nonce)
  return mapResponse(rest, (text, id, role) => decodeField(text, nonce, id, role))
}

/** Demo server side: encode a plaintext page or detail with a fresh nonce. */
export function encodeReviewResponse(value: unknown, nonce: string): unknown {
  const encoded = mapResponse(value, (text, id, role) => encodeField(text, nonce, id, role))
  return { ...(encoded as object), text_encoding: textEncodingVersion, nonce }
}

export function freshNonce() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(16)))
}
