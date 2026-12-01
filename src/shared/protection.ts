import { computed, onBeforeUnmount, onMounted, readonly, ref, watch, type Ref } from 'vue'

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
// review site uses. On desktop Chrome and Edge only its timing detector (Performance) works:
// the toString and getter detectors are switched off there by the library or no longer fire.
// The window-size detector stays off because browser sidebars and zoom trigger it. A busy
// main thread can make one timing scan look open, so the pause needs two open scans in a
// row; a single open scan only holds reads until two closed scans follow. This page hides
// review text and brings it back when the tools close. The library's own copy and
// selection blocking stays off: it covers the whole page, and the scoped guard above keeps
// the reply editor usable. It also clears the console on every check, as that site does.
// Checking is suspended whenever no protected content is on the page.
const shielded = ref(false)
let users = 0
const readers = ref(0)
const readable = ref(false)
export const readingPaused = computed(() => readers.value > 0 && shielded.value)
const detectionOff = import.meta.env.MODE === 'test' || import.meta.env.VITE_REVIEW_SHIELD === '0'
let suspended = true
let roundGeneration = 0
let closedRounds = 0
let openRounds = 0
// Set by the library's open callback after the scan has queued its completion.
let sawOpen = false

function invalidateReadingCheck() {
  roundGeneration++
  closedRounds = 0
  openRounds = 0
  sawOpen = false
  readable.value = false
}

function completeRound(open: boolean) {
  if (open) {
    const opens = openRounds + 1
    invalidateReadingCheck()
    openRounds = opens
    if (opens >= 2) shielded.value = true
  } else {
    openRounds = 0
    if (closedRounds < 2 && ++closedRounds === 2) {
      shielded.value = false
      readable.value = true
    }
  }
}

// Browser automation can inspect console objects like developer tools, so end-to-end
// builds normally turn detection off with VITE_REVIEW_SHIELD=0.
let installed: Promise<boolean> | undefined
function startDetection(): Promise<boolean> {
  if (detectionOff) return Promise.resolve(false)
  installed ??= (async () => {
    try {
      const { default: detect } = await import('disable-devtool')
      const types = detect.DetectorType
      // disable-devtool 0.3.9 captures console.clear during installation and calls it
      // from a scan. Restore the global immediately. A microtask samples once after
      // the synchronous scan, including the detectors that clear the console early.
      const clear = console.clear
      let queued = false
      console.clear = () => {
        if (!queued) {
          queued = true
          const generation = roundGeneration
          queueMicrotask(() => {
            queued = false
            const open = sawOpen || detect.isDevToolOpened()
            sawOpen = false
            if (!suspended && !document.hidden && generation === roundGeneration) completeRound(open)
          })
        }
        clear.call(console)
      }
      try {
        const { success } = detect({
          detectors: [types.RegToString, types.DefineId, types.DateToString, types.FuncToString, types.Debugger, types.Performance, types.DebugLib],
          interval: 300,
          // The library's five-second mobile stop would strand reads waiting for a
          // scan after a route change. Idle monitoring is already suspended here.
          stopIntervalTime: 2_147_483_647,
          clearLog: true,
          disableMenu: false,
          disableSelect: false,
          disableCopy: false,
          disableCut: false,
          disablePaste: false,
          disableIframeParents: false,
          ondevtoolopen: () => {
            if (queued && !suspended && !document.hidden) sawOpen = true
          },
        })
        if (!success) return false
      } finally {
        console.clear = clear
      }
      detect.isSuspend = suspended
      suspend = (value) => { detect.isSuspend = value }
      document.addEventListener('visibilitychange', invalidateReadingCheck)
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

// Detection runs while protected text is shown or a review read is waiting on it.
function activate() {
  suspended = false
  suspend(false)
  return startDetection()
}
function settle() {
  if (users + readers.value > 0) return
  suspended = true
  suspend(true)
  invalidateReadingCheck()
  shielded.value = false
}

function retain() {
  if (users++ > 0) return
  window.addEventListener('keydown', shortcut, true)
  void activate()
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

/**
 * Start a read after two consecutive completed scans report closed. Opening the
 * tools invalidates the result immediately. The detector is a best-effort UI measure.
 */
export async function whenUnobserved<T>(signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> {
  signal?.throwIfAborted()
  if (detectionOff) return read()
  readers.value++
  try {
    if (await waitForInstallation(activate(), signal)) {
      while (!readable.value) {
        await waitForReadable(signal)
      }
    }
    signal?.throwIfAborted()
    return read()
  } finally {
    readers.value--
    settle()
  }
}

function waitForInstallation(installation: Promise<boolean>, signal?: AbortSignal): Promise<boolean> {
  if (!signal) return installation
  signal.throwIfAborted()
  return new Promise<boolean>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', abort)
    function abort() {
      cleanup()
      reject(signal?.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    installation.then((available) => {
      cleanup()
      resolve(available)
    }, (error) => {
      cleanup()
      reject(error)
    })
  })
}

function waitForReadable(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const stop = watch(readable, (ready) => {
      if (!ready) return
      cleanup()
      resolve()
    })
    function cleanup() {
      stop()
      signal?.removeEventListener('abort', abort)
    }
    function abort() {
      cleanup()
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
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
