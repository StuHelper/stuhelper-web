import { onBeforeUnmount, onMounted, readonly, ref, type Ref } from 'vue'

/**
 * Light reading protection for review content. Text inside a protected element cannot be
 * selected, copied, cut, dragged out or opened in the context menu, and while the browser's
 * developer tools are open the review text is hidden. Fields and the inline editor keep
 * their normal behaviour, so writing a reply still works.
 *
 * This only discourages casual copying. Access control, rate limits and `no-store` live on
 * the server; nothing here is a security boundary, and the page never redirects or blocks
 * the user from the rest of the site.
 */

const editable = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], .editor'
const blockedEvents = ['copy', 'cut', 'contextmenu', 'dragstart', 'selectstart'] as const

function block(event: Event) {
  const target = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null
  if (target?.closest(editable)) return
  event.preventDefault()
}

/** Stop copying out of `element` for as long as the component is mounted. */
export function useCopyGuard(element: Ref<HTMLElement | undefined>) {
  onMounted(() => {
    for (const name of blockedEvents) element.value?.addEventListener(name, block)
  })
  onBeforeUnmount(() => {
    for (const name of blockedEvents) element.value?.removeEventListener(name, block)
  })
}

// Developer tools detection. When the console panel is open, the browser reads an
// element's `id` to print it; that read is the signal. Shortcuts that open the tools are
// swallowed while protected content is on the page. Checking stops when the last
// protected element leaves, and the text comes back once the tools are closed.
const shielded = ref(false)
let users = 0
let timer: ReturnType<typeof setInterval> | undefined
let quietRounds = 0

function probe() {
  let opened = false
  const bait = document.createElement('div')
  Object.defineProperty(bait, 'id', { get() { opened = true; return '' } })
  // An open console formats the element and reads its id; the probe line is cleared again.
  console.log(bait)
  console.clear()
  if (opened) {
    quietRounds = 0
    shielded.value = true
  } else if (shielded.value && ++quietRounds >= 2) {
    shielded.value = false
  }
}

function shortcut(event: KeyboardEvent) {
  const key = event.key.toLowerCase()
  const modifier = event.ctrlKey || event.metaKey
  if (key === 'f12' || (modifier && event.shiftKey && ['i', 'j', 'c'].includes(key)) || (modifier && event.altKey && ['i', 'j', 'c'].includes(key)) || (modifier && key === 'u')) {
    event.preventDefault()
  }
}

function retain() {
  if (users++ > 0) return
  window.addEventListener('keydown', shortcut, true)
  if (import.meta.env.MODE === 'test') return
  probe()
  timer = setInterval(probe, 1500)
}

function release() {
  if (--users > 0) return
  window.removeEventListener('keydown', shortcut, true)
  if (timer) clearInterval(timer)
  timer = undefined
  shielded.value = false
}

/** Whether protected text is hidden because developer tools are open. */
export function useDevtoolsShield() {
  onMounted(retain)
  onBeforeUnmount(release)
  return readonly(shielded)
}
