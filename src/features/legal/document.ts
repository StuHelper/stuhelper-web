/**
 * Presentation of a published legal document. The server sends rendered, sanitised HTML whose
 * bytes match the published digest; this module only rearranges it for reading. The leading
 * title and the "label value" block under it are lifted into the page header, chapter headings
 * get anchors for the table of contents, and a paragraph that is entirely bold becomes the
 * key-terms notice. Text and links are never changed.
 *
 * Articles keep a stable anchor, `article-8` for the eighth, so other pages can link to one.
 * Newer versions carry it in their own markup; older published versions do not, so it is
 * added here from the heading text (第八条, 第 8 条, Article 8) without touching the bytes the
 * digest covers.
 */
export interface LegalMeta { label: string; value: string }
export interface LegalHeading { id: string; text: string }
export interface LegalLayout {
  /** The document's own title line, when it starts with one. */
  title: string
  meta: LegalMeta[]
  headings: LegalHeading[]
  html: string
}

const metaLine = /^(\S{1,12})\s+(.{1,80})$/
const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

/** 一 to 九十九 as written in article numbers; undefined for anything else. */
export function chineseNumber(text: string): number | undefined {
  if (/^\d{1,3}$/.test(text)) return Number(text)
  const match = /^([一二两三四五六七八九]?)(十?)([一二三四五六七八九]?)$/.exec(text)
  if (!match || !text) return undefined
  const [, tens = '', ten = '', ones = ''] = match
  if (!ten) return tens && !ones ? digits[tens] : undefined
  return (tens ? digits[tens]! : 1) * 10 + (ones ? digits[ones]! : 0)
}

/** The article number a heading starts with, in Chinese or English numbering. */
export function articleNumber(heading: string): number | undefined {
  const text = heading.trim()
  const chinese = /^第\s*([一二两三四五六七八九十〇零\d]{1,4})\s*条/.exec(text)
  if (chinese?.[1]) return chineseNumber(chinese[1])
  const english = /^Article\s+(\d{1,3})\b/i.exec(text)
  return english?.[1] ? Number(english[1]) : undefined
}

export function layoutDocument(html: string, version: string): LegalLayout {
  const page = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html')
  const root = page.body.firstElementChild
  if (!root) return { title: '', meta: [], headings: [], html }

  let title = ''
  const first = root.firstElementChild
  if (first?.tagName === 'H1') {
    title = first.textContent?.trim() ?? ''
    first.remove()
  }

  // The template opens with "版本 3.0<br>修订日期 …" lines. Lift them only when every line has
  // that shape and one of them carries this version, so ordinary prose is never taken.
  const meta: LegalMeta[] = []
  const block = root.firstElementChild
  if (block?.tagName === 'P' && block.querySelector('br') && !block.querySelector('a, strong')) {
    const lines = (block.textContent ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
    const pairs = lines.map((line) => metaLine.exec(line))
    if (pairs.length > 0 && pairs.every(Boolean) && pairs.some((pair) => pair?.[2] === version)) {
      for (const pair of pairs) if (pair?.[1] && pair[2]) meta.push({ label: pair[1], value: pair[2] })
      block.remove()
    }
  }

  for (const paragraph of root.querySelectorAll(':scope > p')) {
    const nodes = [...paragraph.childNodes].filter((node) => node.nodeType !== Node.TEXT_NODE || node.textContent?.trim())
    if (nodes.length === 1 && nodes[0] instanceof Element && nodes[0].tagName === 'STRONG') paragraph.classList.add('legal-key')
  }

  const headings: LegalHeading[] = []
  const used = new Set<string>()
  root.querySelectorAll(':scope > h2').forEach((heading, index) => {
    const text = heading.textContent?.trim() ?? ''
    const article = articleNumber(text)
    let id = heading.id || (article ? `article-${article}` : '')
    if (!id || used.has(id)) id = `section-${index + 1}`
    used.add(id)
    heading.id = id
    headings.push({ id, text })
  })
  for (const table of root.querySelectorAll('table')) {
    const frame = page.createElement('div')
    frame.className = 'legal-table'
    table.replaceWith(frame)
    frame.append(table)
  }
  return { title, meta, headings, html: root.innerHTML }
}
