// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The detector library reports through these callbacks; the test opens and closes the tools.
const hooks: { open?: () => void; close?: () => void } = {}
vi.mock('disable-devtool', () => {
  const detect = Object.assign((options: { ondevtoolopen: () => void; ondevtoolclose: () => void }) => {
    hooks.open = options.ondevtoolopen
    hooks.close = options.ondevtoolclose
    return { success: true, reason: '' }
  }, { DetectorType: {}, isSuspend: false })
  return { default: detect }
})

beforeEach(() => {
  vi.resetModules()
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

it('holds review reads while the tools are open and releases them when they close', async () => {
  const { whenUnobserved } = await import('./protection')
  let done = false
  void whenUnobserved().then(() => { done = true })
  await vi.advanceTimersByTimeAsync(0)
  hooks.open?.()
  await vi.advanceTimersByTimeAsync(5000)
  expect(done).toBe(false)
  hooks.close?.()
  await vi.advanceTimersByTimeAsync(0)
  expect(done).toBe(true)
})

it('gives up waiting when the read is cancelled', async () => {
  const { whenUnobserved } = await import('./protection')
  const controller = new AbortController()
  const waiting = whenUnobserved(controller.signal)
  await vi.advanceTimersByTimeAsync(0)
  hooks.open?.()
  await vi.advanceTimersByTimeAsync(700)
  controller.abort()
  await expect(waiting).rejects.toBeDefined()
})
