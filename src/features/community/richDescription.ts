export type RichNode =
  | { type: 'text'; text: string }
  | { type: 'br' }
  | { type: 'img'; src: string; alt: string }
  | { type: 'element'; tag: string; href?: string; children: RichNode[] }

const DROP_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'svg', 'meta', 'link', 'noscript', 'template'])
const ALLOWED_TAGS = new Set([
  'p', 'br', 'strong', 'b', 'em', 'i', 'u',
  'ul', 'ol', 'li', 'blockquote', 'h3', 'h4',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'a', 'img',
])
const BLOCK_UNWRAP_TAGS = new Set(['div', 'section', 'article', 'header', 'footer'])

export function normalizeSafeImageUrl(raw: string | null | undefined): string {
  const val = (raw ?? '').trim()
  if (!val) return ''
  const lower = val.toLowerCase()
  if (lower.includes('spacer.gif')) return ''
  if (lower.startsWith('blob:') || lower.startsWith('data:') || lower.startsWith('javascript:') || lower.startsWith('vbscript:') || lower.startsWith('file:')) {
    return ''
  }
  if (val.startsWith('/sscv/')) {
    return `https://bykc.buaa.edu.cn${val}`
  }
  if (val.startsWith('/') && !val.startsWith('//')) {
    return val
  }
  if (lower.startsWith('http://bykc.buaa.edu.cn/')) {
    return `https://${val.slice('http://'.length)}`
  }
  if (lower.startsWith('https://') || lower.startsWith('http://')) {
    return val
  }
  return ''
}

export function normalizeSafeLinkUrl(raw: string | null | undefined): string {
  const val = (raw ?? '').trim()
  if (!val) return ''
  const lower = val.toLowerCase()
  if (lower.startsWith('https://') || lower.startsWith('http://')) {
    return val
  }
  return ''
}

function walkNode(node: Node): RichNode[] {
  if (node.nodeType === 3 /* TEXT_NODE */) {
    const text = node.textContent ?? ''
    if (!text.trim() && !text.includes(' ')) return []
    return [{ type: 'text', text: text.replace(/\s+/g, ' ') }]
  }
  if (node.nodeType !== 1 /* ELEMENT_NODE */) return []

  const el = node as Element
  const tag = el.tagName.toLowerCase()
  if (DROP_TAGS.has(tag)) return []

  if (tag === 'br') return [{ type: 'br' }]

  if (tag === 'img') {
    const src = normalizeSafeImageUrl(el.getAttribute('src'))
    if (!src) return []
    return [{ type: 'img', src, alt: (el.getAttribute('alt') ?? '').trim() }]
  }

  const children: RichNode[] = []
  el.childNodes.forEach((child) => {
    children.push(...walkNode(child))
  })

  if (tag === 'a') {
    const href = normalizeSafeLinkUrl(el.getAttribute('href'))
    if (!href) return children
    return children.length ? [{ type: 'element', tag: 'a', href, children }] : []
  }

  if (ALLOWED_TAGS.has(tag)) {
    if (children.length === 0 && tag !== 'td' && tag !== 'th') return []
    return [{ type: 'element', tag, children }]
  }

  if (BLOCK_UNWRAP_TAGS.has(tag)) {
    if (!children.length) return []
    return [{ type: 'element', tag: 'p', children }]
  }

  return children
}

export function sanitizeRichHtmlToNodes(rawHtml?: string): RichNode[] {
  const html = (rawHtml ?? '').trim()
  if (!html) return []
  const parser = new DOMParser()
  const doc = parser.parseFromString(html, 'text/html')
  const out: RichNode[] = []
  doc.body.childNodes.forEach((child) => {
    out.push(...walkNode(child))
  })
  return out
}
