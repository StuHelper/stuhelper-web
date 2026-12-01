// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let scan: (open: boolean, callbackOnly?: boolean) => void
let detectorSuspended: () => boolean
function mockDetector({ installDelay = 0, success = true } = {}) {
  vi.doMock('disable-devtool', async () => {
    await new Promise((resolve) => setTimeout(resolve, installDelay))
    let observed = false
    const detect = Object.assign(({ ondevtoolopen }: { ondevtoolopen: () => void }) => {
      const clear = console.clear
      scan = (open, callbackOnly) => {
        if (detect.isSuspend) return
        // The real library may clear several times during a scan before reporting its result.
        clear()
        clear()
        if (open && callbackOnly) ondevtoolopen()
        observed = open && !callbackOnly
      }
      return { success, reason: '' }
    }, { DetectorType: {}, isSuspend: false, isDevToolOpened: () => observed })
    detectorSuspended = () => detect.isSuspend
    return { default: detect }
  })
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.stubEnv('MODE', 'production')
  vi.stubEnv('VITE_REVIEW_SHIELD', '')
  vi.spyOn(console, 'clear').mockImplementation(() => {})
  mockDetector()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function complete(open: boolean, callbackOnly = false) {
  scan(open, callbackOnly)
  await vi.advanceTimersByTimeAsync(0)
}

it('waits for two completed closed scans after a delayed installation', async () => {
  mockDetector({ installDelay: 1000 })
  const { whenUnobserved } = await import('./protection')
  const clear = console.clear
  const read = vi.fn(async () => 'review')
  const waiting = whenUnobserved(undefined, read)
  await vi.advanceTimersByTimeAsync(5000)
  expect(console.clear).toBe(clear)
  expect(read).not.toHaveBeenCalled()
  await complete(false)
  expect(read).not.toHaveBeenCalled()
  await complete(false)
  await expect(waiting).resolves.toBe('review')
})

it('keeps reads paused across an isolated closed scan and resumes after two closed scans', async () => {
  const { whenUnobserved, readingPaused } = await import('./protection')
  const read = vi.fn(async () => 'review')
  const waiting = whenUnobserved(undefined, read)
  await vi.advanceTimersByTimeAsync(0)
  await complete(true)
  await complete(true)
  expect(readingPaused.value).toBe(true)
  await complete(false)
  await complete(true)
  await complete(false)
  expect(read).not.toHaveBeenCalled()
  expect(readingPaused.value).toBe(true)
  await complete(false)
  await expect(waiting).resolves.toBe('review')
  expect(readingPaused.value).toBe(false)
})

it('treats a single open scan as noise: no pause notice, but the read waits for two closed scans', async () => {
  const { whenUnobserved, readingPaused } = await import('./protection')
  const read = vi.fn(async () => 'review')
  const waiting = whenUnobserved(undefined, read)
  await vi.advanceTimersByTimeAsync(0)
  await complete(true, true)
  expect(readingPaused.value).toBe(false)
  await complete(false)
  expect(read).not.toHaveBeenCalled()
  await complete(false)
  await expect(waiting).resolves.toBe('review')
})

it('counts an open callback after early clears as one scan and pauses on the second callback scan', async () => {
  const { whenUnobserved, readingPaused } = await import('./protection')
  const read = vi.fn(async () => 'review')
  const waiting = whenUnobserved(undefined, read)
  await vi.advanceTimersByTimeAsync(0)
  await complete(true, true)
  expect(readingPaused.value).toBe(false)
  await complete(true, true)
  expect(readingPaused.value).toBe(true)
  expect(read).not.toHaveBeenCalled()
  await complete(false)
  await complete(false)
  await expect(waiting).resolves.toBe('review')
})

it('requires fresh scans when detection resumes after the last reader leaves', async () => {
  const { whenUnobserved, readingPaused } = await import('./protection')
  const first = whenUnobserved(undefined, async () => 'first')
  await vi.advanceTimersByTimeAsync(0)
  await complete(false)
  await complete(false)
  await first
  expect(detectorSuspended()).toBe(true)
  const controller = new AbortController()
  const read = vi.fn(async () => 'second')
  const second = whenUnobserved(controller.signal, read)
  const rejection = expect(second).rejects.toBeDefined()
  await vi.advanceTimersByTimeAsync(3000)
  expect(read).not.toHaveBeenCalled()
  expect(detectorSuspended()).toBe(false)
  await complete(true)
  await complete(true)
  expect(readingPaused.value).toBe(true)
  controller.abort()
  await rejection
  expect(detectorSuspended()).toBe(true)
  expect(readingPaused.value).toBe(false)
})

it('cancels one pending read and removes its listeners while another still waits', async () => {
  const { whenUnobserved, readingPaused } = await import('./protection')
  const controller = new AbortController()
  const add = vi.spyOn(controller.signal, 'addEventListener')
  const remove = vi.spyOn(controller.signal, 'removeEventListener')
  const cancelledRead = vi.fn(async () => 'cancelled')
  const cancelled = whenUnobserved(controller.signal, cancelledRead)
  const rejection = expect(cancelled).rejects.toBeDefined()
  const second = whenUnobserved(undefined, async () => 'remaining')
  await vi.advanceTimersByTimeAsync(0)
  await complete(true)
  await complete(true)
  controller.abort()
  await rejection
  const added = add.mock.calls.map(([, handler]) => handler)
  expect(added).toHaveLength(2)
  expect(new Set(remove.mock.calls.map(([, handler]) => handler))).toEqual(new Set(added))
  expect(cancelledRead).not.toHaveBeenCalled()
  expect(readingPaused.value).toBe(true)
  await complete(false)
  await complete(false)
  await expect(second).resolves.toBe('remaining')
  expect(detectorSuspended()).toBe(true)
  expect(readingPaused.value).toBe(false)
})

it('releases the reader when cancelled during the detector installation', async () => {
  mockDetector({ installDelay: 1000 })
  const { whenUnobserved } = await import('./protection')
  const controller = new AbortController()
  const read = vi.fn(async () => 'review')
  const waiting = whenUnobserved(controller.signal, read)
  const rejection = expect(waiting).rejects.toBeDefined()
  controller.abort()
  await rejection
  await vi.advanceTimersByTimeAsync(1000)
  expect(detectorSuspended()).toBe(true)
  expect(read).not.toHaveBeenCalled()
})

it('discards samples when the document is hidden and waits for fresh visible scans', async () => {
  const { whenUnobserved } = await import('./protection')
  let hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  const read = vi.fn(async () => 'review')
  const waiting = whenUnobserved(undefined, read)
  await vi.advanceTimersByTimeAsync(0)
  await complete(false)
  hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  await complete(false)
  await complete(false)
  hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  await complete(false)
  expect(read).not.toHaveBeenCalled()
  await complete(false)
  await expect(waiting).resolves.toBe('review')
})

it('keeps the existing availability fallback when the detector declines to install', async () => {
  mockDetector({ success: false })
  const { whenUnobserved } = await import('./protection')
  const waiting = whenUnobserved(undefined, async () => 'review')
  await vi.advanceTimersByTimeAsync(0)
  await expect(waiting).resolves.toBe('review')
})
