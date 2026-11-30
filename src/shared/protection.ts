import { onBeforeUnmount, onMounted, readonly, ref, watch, type Ref } from 'vue'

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

// Developer tools detection uses disable-devtool, the open-source library the PKU course
// review site uses, with all its detectors except the window-size one (browser sidebars and
// zoom trigger it for ordinary readers). Where that site redirects away, this page only
// hides review text and brings it back when the tools close. The library's own copy and
// selection blocking stays off: it covers the whole page, and the scoped guard above keeps
// the reply editor usable. It also clears the console on every check, as that site does.
// Checking is suspended whenever no protected content is on the page.
const shielded = ref(false)
let users = 0
// Review reads waiting for the first check also keep detection running.
let readers = 0
const detectionOff = import.meta.env.MODE === 'test' || import.meta.env.VITE_REVIEW_SHIELD === '0'

// Browser automation that listens to the console (Playwright, DevTools Protocol clients)
// looks exactly like open developer tools, so end-to-end builds turn detection off with
// VITE_REVIEW_SHIELD=0. Production builds never set it.
let installed: Promise<boolean> | undefined
function startDetection(): Promise<boolean> {
  if (detectionOff) return Promise.resolve(false)
  installed ??= (async () => {
    try {
      const { default: detect } = await import('disable-devtool')
      const types = detect.DetectorType
      detect({
        detectors: [types.RegToString, types.DefineId, types.DateToString, types.FuncToString, types.Debugger, types.Performance, types.DebugLib],
        interval: 500,
        clearLog: true,
        disableMenu: false,
        disableSelect: false,
        disableCopy: false,
        disableCut: false,
        disablePaste: false,
        disableIframeParents: false,
        ondevtoolopen: () => { shielded.value = true },
        ondevtoolclose: () => { shielded.value = false },
      })
      detect.isSuspend = users + readers === 0
      suspend = (value) => { detect.isSuspend = value }
      return true
    } catch {
      // Without the detector the page behaves as before: text is shown and reads go ahead.
      return false
    }
  })()
  return installed
}
// Replaced by the library's switch once detection has started.
let suspend: (value: boolean) => void = () => undefined

function shortcut(event: KeyboardEvent) {
  const key = event.key.toLowerCase()
  const modifier = event.ctrlKey || event.metaKey
  if (key === 'f12' || (modifier && event.shiftKey && ['i', 'j', 'c'].includes(key)) || (modifier && event.altKey && ['i', 'j', 'c'].includes(key)) || (modifier && key === 'u')) {
    event.preventDefault()
  }
}

// Detection runs while protected text is shown or a review read is waiting on it. While it is
// suspended its last answer goes stale, so after resuming a read waits for a fresh round.
let suspended = true
let resumedAt = 0
function activate() {
  if (suspended) {
    suspended = false
    resumedAt = performance.now()
  }
  suspend(false)
  void startDetection()
}
function settle() {
  if (users + readers > 0) return
  suspended = true
  suspend(true)
  shielded.value = false
}

function retain() {
  if (users++ > 0) return
  window.addEventListener('keydown', shortcut, true)
  activate()
}

function release() {
  if (--users > 0) return
  window.removeEventListener('keydown', shortcut, true)
  settle()
}

/** Whether protected text is hidden because developer tools are open. */
export function useDevtoolsShield() {
  onMounted(retain)
  onBeforeUnmount(release)
  return readonly(shielded)
}

// The library checks on a 500 ms timer. A read waits until the detector is installed and has
// run one full round, so tools that were already open are seen before any review text is
// requested. The round is counted from installation, not from the first call.
const firstRound = 600
let firstCheck: Promise<boolean> | undefined
/** True while a review read is held back because the tools are open; pages show a notice. */
const paused = ref(false)
export const readingPaused = readonly(paused)

/**
 * Resolve once the developer tools are known to be closed. Review text is requested only
 * after this, so with the tools open the network panel never receives it; the read
 * continues by itself when they close. Like the rest of this module, this discourages
 * casual copying and is not access control.
 */
export async function whenUnobserved(signal?: AbortSignal): Promise<void> {
  if (detectionOff) return
  signal?.throwIfAborted()
  readers++
  activate()
  const cleanups: (() => void)[] = []
  try {
    firstCheck ??= startDetection().then(async (available) => {
      if (available) await new Promise((resolve) => setTimeout(resolve, firstRound))
      return available
    })
    const available = await raceAbort(firstCheck, signal, cleanups)
    if (!available) return
    const fresh = resumedAt + firstRound - performance.now()
    if (fresh > 0) await raceAbort(new Promise((resolve) => setTimeout(resolve, fresh)), signal, cleanups)
    if (!shielded.value) return
    paused.value = true
    await raceAbort(new Promise<void>((resolve) => {
      const stop = watch(shielded, (open) => { if (!open) resolve() })
      cleanups.push(stop)
    }), signal, cleanups)
  } finally {
    for (const cleanup of cleanups) cleanup()
    readers--
    if (readers === 0) paused.value = false
    settle()
  }
}

// Wait for `work`, or reject when the read is cancelled; the abort listener is removed either way.
function raceAbort<T>(work: Promise<T>, signal: AbortSignal | undefined, cleanups: (() => void)[]) {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    cleanups.push(() => signal.removeEventListener('abort', abort))
    work.then(resolve, reject)
  })
}

/**
 * A faint repeating mark with the reader's short account code over review text, so a
 * screenshot or photo of a review shows whose session it came from. It only repeats the
 * reader's own code back to them and is hidden from assistive technology and printing.
 */
export function watermarkImage(code: string) {
  if (!code) return 'none'
  const text = `StuHelper · ${code}`.replace(/[<>&"']/g, '')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140"><text x="120" y="70" text-anchor="middle" dominant-baseline="middle" transform="rotate(-20 120 70)" font-family="system-ui, sans-serif" font-size="13" fill="rgb(128,128,128)" fill-opacity="0.13">${text}</text></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}
