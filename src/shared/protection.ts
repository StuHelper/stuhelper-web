import { onBeforeUnmount, onMounted, type Ref } from 'vue'

/**
 * Light reading protection for review content. Text inside a protected element cannot be
 * selected, copied, cut, dragged out or opened in the context menu. Fields and the inline
 * editor keep their normal behaviour, so writing a reply still works.
 *
 * Anti-scraping security boundaries live on the server (`stuhelper-guard` atomic quotas,
 * risk scoring, Tencent Captcha challenges, and short-lived passes); this module never uses
 * developer-tool detection or `disable-devtool`.
 */

const editable = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], .editor'
const blockedEvents = ['copy', 'cut', 'contextmenu', 'dragstart', 'selectstart'] as const

function block(event: Event) {
  const target = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null
  if (target?.closest(editable)) return
  event.preventDefault()
}

/** Stop casual copying out of `element` for as long as the component is mounted. */
export function useCopyGuard(element: Ref<HTMLElement | undefined>) {
  onMounted(() => {
    for (const name of blockedEvents) element.value?.addEventListener(name, block)
  })
  onBeforeUnmount(() => {
    for (const name of blockedEvents) element.value?.removeEventListener(name, block)
  })
}

/**
 * A faint repeating SVG watermark with the reader's short account code over review text,
 * hidden from assistive technology and printing. Opacity is clamped to a subtle upper bound
 * so readability and scroll frame rate remain unaffected.
 */
export function watermarkImage(code: string, opacity = 0.13) {
  if (!code) return 'none'
  const clamped = Math.min(Math.max(Number.isFinite(opacity) ? opacity : 0.13, 0.04), 0.25)
  const text = `StuHelper · ${code}`.replace(/[<>&"']/g, '')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140"><text x="120" y="70" text-anchor="middle" dominant-baseline="middle" transform="rotate(-20 120 70)" font-family="system-ui, sans-serif" font-size="13" fill="rgb(128,128,128)" fill-opacity="${clamped}">${text}</text></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}
