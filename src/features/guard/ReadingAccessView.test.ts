// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App, type Slots } from 'vue'
import { VueQueryPlugin } from '@tanstack/vue-query'
import { defaultLocale, i18n, timeZone } from '../../app/i18n'
import { createFormatters } from '../../shared/format'
import { createWebQueryClient } from '../../shared/query'
import { ApiError } from '../../shared/api/errors'
import ReadingAccessView from './ReadingAccessView.vue'

const api = vi.hoisted(() => ({ readingRestriction: vi.fn(), appealReading: vi.fn() }))
vi.mock('./api', () => ({ useAccessGuard: () => api }))
vi.mock('../account/MeLayout.vue', () => ({
  default: {
    setup: (_props: unknown, { slots }: { slots: Slots }) => () => h('main', slots.default?.()),
  },
}))

const caseId = 'fixture-reading-case'
const appealPath = `/api/v1/guard/me/reading-cases/${caseId}/appeals`
const deadline = new Date('2026-11-30T08:00:05Z')
const t = i18n.global.t
const format = createFormatters(defaultLocale, timeZone)
let app: App | undefined
let host: HTMLElement

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-11-30T08:00:00Z'))
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(() => {
  app?.unmount()
  app = undefined
  host.remove()
  vi.useRealTimers()
  vi.resetAllMocks()
})

async function flush() {
  for (let index = 0; index < 20; index++) await nextTick()
}

async function mount() {
  app = createApp(ReadingAccessView).use(i18n).use(VueQueryPlugin, { queryClient: createWebQueryClient() })
  app.mount(host)
  await flush()
}

function button(label: string) {
  const value = Array.from(host.querySelectorAll('button')).find((item) => item.textContent?.trim() === label)
  if (!value) throw new Error(`Missing button ${label}`)
  return value
}

async function enterAppeal(value: string) {
  const field = host.querySelector('textarea')
  if (!field) throw new Error('Missing appeal field')
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

it('shows the temporary restriction and reloads access after it expires', async () => {
  api.readingRestriction
    .mockResolvedValueOnce({ state: 'temporary', case_id: caseId, until: deadline.toISOString(), appeal_path: appealPath })
    .mockResolvedValueOnce({ state: 'clear', case_id: caseId, appeal_path: appealPath })

  await mount()
  expect(host.querySelector('[role="status"]')?.textContent?.trim()).toBe(
    t('academic.readingAccess.temporary', { time: format.dateTime(deadline.toISOString()) }),
  )
  expect(host.textContent).toContain(t('academic.readingAccess.case', { id: caseId }))
  expect(api.readingRestriction).toHaveBeenCalledOnce()

  await vi.advanceTimersByTimeAsync(5_999)
  expect(api.readingRestriction).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  await flush()
  expect(api.readingRestriction).toHaveBeenCalledTimes(2)
  expect(host.textContent).toContain(t('academic.readingAccess.clear'))
  expect(host.querySelector('textarea')).not.toBeNull()
})

it('displays a permanent restriction and retries the original appeal with the same key', async () => {
  api.readingRestriction.mockResolvedValue({ state: 'permanent', case_id: caseId, appeal_path: appealPath })
  api.appealReading
    .mockRejectedValueOnce(new ApiError('network', true))
    .mockResolvedValueOnce({ appeal_id: 'fixture-appeal', submitted_at: '2026-11-30T08:02:00Z' })

  await mount()
  expect(host.querySelector('[role="status"]')?.textContent?.trim()).toBe(t('academic.readingAccess.permanent'))
  const submit = button(t('academic.readingAccess.appeal'))
  expect(submit.disabled).toBe(true)
  await enterAppeal('  Please review the case.  ')
  submit.click()
  await flush()

  expect(host.querySelector('[role="alert"]')?.textContent).toContain(t('common.uncertain'))
  expect(submit.disabled).toBe(true)
  expect(host.querySelector('textarea')?.value).toBe('  Please review the case.  ')
  button(t('common.retryOriginal')).click()
  await flush()

  expect(api.appealReading).toHaveBeenCalledTimes(2)
  expect(api.appealReading).toHaveBeenNthCalledWith(1, caseId, 'Please review the case.', expect.any(String))
  expect(api.appealReading.mock.lastCall).toEqual(api.appealReading.mock.calls[0])
  expect(Array.from(host.querySelectorAll('[role="status"]'), node => node.textContent?.trim())).toContain(
    t('academic.readingAccess.appealed', { time: format.dateTime('2026-11-30T08:02:00Z') }),
  )
  expect(host.querySelector('form')).toBeNull()
})

it('clears the expiration timer when leaving the page', async () => {
  api.readingRestriction.mockResolvedValue({ state: 'temporary', case_id: caseId, until: deadline.toISOString(), appeal_path: appealPath })
  await mount()
  app?.unmount()
  app = undefined
  await vi.advanceTimersByTimeAsync(6_000)
  expect(api.readingRestriction).toHaveBeenCalledOnce()
})
