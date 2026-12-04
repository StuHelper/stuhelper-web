import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/errors'
import type { Unread } from './api'
import { refreshUnread, resetUnread, unreadError, unreadSummary, writeUnread } from './unread'

const stats = (interaction: number, verification = 0): Unread => ({
  count: interaction + verification,
  by_box: { interaction, review: 0, verification, system: 0 },
  by_type: { interaction, business: verification, security: 0, account: 0 },
})

afterEach(() => {
  resetUnread()
  vi.useRealTimers()
})

it('shares a full summary and only reloads when forced or stale', async () => {
  vi.useFakeTimers()
  let calls = 0
  const read = () => Promise.resolve(stats(++calls, 1))
  await Promise.all([refreshUnread(read), refreshUnread(read)])
  expect(calls).toBe(1)
  expect(unreadSummary.value).toEqual(stats(1, 1))
  await refreshUnread(read)
  expect(calls).toBe(1)
  await refreshUnread(read, true)
  expect(unreadSummary.value).toEqual(stats(2, 1))
  vi.advanceTimersByTime(61_000)
  await refreshUnread(read)
  expect(unreadSummary.value).toEqual(stats(3, 1))
})

it('retains confirmed counts and reports the refresh failure separately', async () => {
  await refreshUnread(async () => stats(3, 1))
  await refreshUnread(async () => { throw new ApiError('unavailable') }, true)
  expect(unreadSummary.value).toEqual(stats(3, 1))
  expect(unreadError.value).toBe('unavailable')
  await refreshUnread(async () => stats(4, 1), true)
  expect(unreadSummary.value).toEqual(stats(4, 1))
  expect(unreadError.value).toBe('')
})

it('keeps a newer mark-all-read result when an older count request finishes', async () => {
  let finish!: (value: Unread) => void
  const pending = refreshUnread(() => new Promise<Unread>((resolve) => { finish = resolve }), true)
  expect(await writeUnread(async () => stats(0, 1))).toBe(true)
  finish(stats(7, 1))
  await pending
  expect(unreadSummary.value).toEqual(stats(0, 1))
  const read = vi.fn(async () => stats(7, 1))
  await refreshUnread(read)
  expect(read).not.toHaveBeenCalled()
})

it('abandons reads and writes from the old account after reset', async () => {
  let finishRead!: (value: Unread) => void
  let finishWrite!: (value: Unread) => void
  const pending = refreshUnread(() => new Promise<Unread>((resolve) => { finishRead = resolve }), true)
  const writing = writeUnread(() => new Promise<Unread>((resolve) => { finishWrite = resolve }))
  const ignored = vi.fn(async () => stats(0))
  expect(await writeUnread(ignored)).toBe(false)
  expect(ignored).not.toHaveBeenCalled()
  resetUnread()
  expect(await writeUnread(async () => stats(3, 2))).toBe(true)
  finishRead(stats(7))
  finishWrite(stats(0))
  await pending
  expect(await writing).toBe(false)
  expect(unreadSummary.value).toEqual(stats(3, 2))
})
