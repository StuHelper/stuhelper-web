// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The detector library reports through these callbacks; the tests open and close the tools.
const hooks: { open?: () => void; close?: () => void } = {}
function mockDetector(installDelay = 0) {
  vi.doMock('disable-devtool', async () => {
    await new Promise((resolve) => setTimeout(resolve, installDelay))
    const detect = Object.assign((options: { ondevtoolopen: () => void; ondevtoolclose: () => void }) => {
      hooks.open = options.ondevtoolopen
      hooks.close = options.ondevtoolclose
      return { success: true, reason: '' }
    }, { DetectorType: {}, isSuspend: false })
    return { default: detect }
  })
}

beforeEach(() => {
  vi.resetModules()
  mockDetector()
  vi.useFakeTimers()
  vi.stubEnv('MODE', 'production')
  vi.stubEnv('VITE_REVIEW_SHIELD', '')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it('lets a review read through after one detection round when the tools are closed', async () => {
  const { whenUnobserved } = await import('./protection')
  let done = false
  void whenUnobserved().then(() => { done = true })
  await vi.advanceTimersByTimeAsync(599)
  expect(done).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(done).toBe(true)
})

it('counts the first round from when the detector is installed, not from the first read', async () => {
  mockDetector(1000)
  const { whenUnobserved } = await import('./protection')
  let done = false
  void whenUnobserved().then(() => { done = true })
  await vi.advanceTimersByTimeAsync(1000)
  hooks.open?.()
  await vi.advanceTimersByTimeAsync(5000)
  expect(done).toBe(false)
})

it('holds review reads while the tools are open, shows the pause, and releases them when they close', async () => {
  const { whenUnobserved, readingPaused } = await import('./protection')
  let done = false
  void whenUnobserved().then(() => { done = true })
  await vi.advanceTimersByTimeAsync(0)
  hooks.open?.()
  await vi.advanceTimersByTimeAsync(5000)
  expect(done).toBe(false)
  expect(readingPaused.value).toBe(true)
  hooks.close?.()
  await vi.advanceTimersByTimeAsync(0)
  expect(done).toBe(true)
  expect(readingPaused.value).toBe(false)
})

it('gives up waiting when the read is cancelled, without leaving the pause on', async () => {
  const { whenUnobserved, readingPaused } = await import('./protection')
  const controller = new AbortController()
  const waiting = whenUnobserved(controller.signal)
  await vi.advanceTimersByTimeAsync(0)
  hooks.open?.()
  await vi.advanceTimersByTimeAsync(700)
  controller.abort()
  await expect(waiting).rejects.toBeDefined()
  expect(readingPaused.value).toBe(false)
})
