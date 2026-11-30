import { layoutDocument } from '../legal/document'

/**
 * Reading layout of the course review FAQ. The server sends rendered, sanitised HTML; like
 * `layoutDocument`, this only rearranges it: the leading title and version lines go, each
 * question and the content under it become one section with an anchor, lists whose items all
 * open with a bold lead become point blocks, and longer quoted examples get a wrapper so they
 * can be styled. Every character of text and every link stays as sent.
 *
 * The published FAQ groups its questions under h2 headings and asks each question as h3; a
 * text without h3 headings treats its h2 headings as the questions.
 */
export interface FaqHeading {
  id: string
  text: string
  /** `group` for an h2 above questions, `question` for a question heading. */
  kind: 'group' | 'question'
  /** 1-based position among the questions, shown beside it in the text and the contents. */
  number?: number
}
export interface FaqLayout { html: string; headings: FaqHeading[] }

// Quoted examples of at least this many characters read as an example sentence; shorter
// quotes are terms such as “推荐” and stay plain.
const quote = /“[^“”]{8,200}”|«[^«»]{8,200}»|「[^「」]{8,200}」/g

export function layoutFaq(html: string, version: string): FaqLayout {
  const page = new DOMParser().parseFromString(`<div>${layoutDocument(html, version).html}</div>`, 'text/html')
  const root = page.body.firstElementChild
  if (!root) return { html, headings: [] }

  const questionTag = root.querySelector(':scope > h3') ? 'H3' : 'H2'
  const headings: FaqHeading[] = []
  let section: HTMLElement | undefined
  for (const node of [...root.childNodes]) {
    if (node instanceof HTMLElement && node.tagName === questionTag) {
      const number = headings.filter((heading) => heading.kind === 'question').length + 1
      node.id = `faq-question-${number}`
      node.tabIndex = -1
      node.classList.add('faq-question-title')
      headings.push({ id: node.id, text: node.textContent?.trim() ?? '', kind: 'question', number })
      section = page.createElement('section')
      section.className = 'faq-question'
      section.setAttribute('aria-labelledby', node.id)
      node.replaceWith(section)
      section.append(node)
      continue
    }
    if (node instanceof HTMLElement && node.tagName === 'H2') {
      const number = headings.filter((heading) => heading.kind === 'group').length + 1
      node.id = `faq-group-${number}`
      node.tabIndex = -1
      node.classList.add('faq-group')
      headings.push({ id: node.id, text: node.textContent?.trim() ?? '', kind: 'group' })
      section = undefined
      continue
    }
    section?.append(node)
  }

  for (const list of root.querySelectorAll('ul, ol')) {
    const items = [...list.children]
    if (items.length > 0 && items.every(leadsWithStrong)) {
      list.classList.add('faq-points')
      for (const item of items) dropLeadColon(item)
    }
  }
  markQuotes(page, root)
  return { html: root.innerHTML, headings }
}

// A card shows its bold lead on its own line, so the colon that joined it to the sentence in
// the source text ("**饱含事实：** …" or "**Facts**: …") would dangle; drop it on either side.
const colon = /^[\s\u00a0]*[:：][\s\u00a0]*/
function dropLeadColon(item: Element) {
  const lead = item.querySelector(':scope > strong')
  if (!lead) return
  const last = lead.lastChild
  if (last?.nodeType === Node.TEXT_NODE) last.textContent = last.textContent!.replace(/[\s\u00a0]*[:：][\s\u00a0]*$/, '')
  const next = lead.nextSibling
  if (next?.nodeType === Node.TEXT_NODE) next.textContent = next.textContent!.replace(colon, '')
}

function leadsWithStrong(item: Element) {
  const first = [...item.childNodes].find((node) => node.nodeType !== Node.TEXT_NODE || node.textContent?.trim())
  return item.tagName === 'LI' && first instanceof Element && first.tagName === 'STRONG'
}

function markQuotes(page: Document, root: Element) {
  const walker = page.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node.parentElement?.closest('h1, h2, h3, h4, a, code, pre') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  })
  const texts: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node instanceof Text) texts.push(node)
  for (const text of texts) {
    const value = text.data
    const matches = [...value.matchAll(quote)]
    if (matches.length === 0) continue
    const parts: Node[] = []
    let at = 0
    for (const match of matches) {
      if (match.index > at) parts.push(page.createTextNode(value.slice(at, match.index)))
      const span = page.createElement('span')
      span.className = 'faq-quote'
      span.textContent = match[0]
      parts.push(span)
      at = match.index + match[0].length
    }
    if (at < value.length) parts.push(page.createTextNode(value.slice(at)))
    text.replaceWith(...parts)
  }
}
