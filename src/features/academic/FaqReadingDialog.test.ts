// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App, type Slots } from 'vue'
import { i18n } from '../../app/i18n'
import { ApiError } from '../../shared/api/errors'
import type { ReadingAttempt } from '../legal/api'
import FaqReadingDialog from './FaqReadingDialog.vue'

const api = vi.hoisted(() => ({ readingStatus: vi.fn(), startReading: vi.fn(), confirmReading: vi.fn() }))
vi.mock('../legal/api', () => ({ reviewFaqSlug: 'review-faq', useLegalApi: () => api }))
vi.mock('../../shared/ui/SheetDialog.vue', () => ({
  default: {
    props: ['open'],
    setup: (props: { open: boolean }, { slots }: { slots: Slots }) =>
      () => props.open ? h('section', { role: 'dialog' }, slots.default?.()) : null,
  },
}))

let app: App | undefined
let host: HTMLElement
const confirmed = vi.fn()
const t = i18n.global.t
const attempt = (version: string): ReadingAttempt => ({
  available_at: new Date(Date.now() + 20_000).toISOString(),
  document: {
    slug: 'review-faq', title: `FAQ ${version}`, version, locale: 'ar-EG', available_locales: ['ar-EG'],
    kind: 'help', effective_date: '2026-11-30', published_at: '2026-11-30T00:00:00Z',
    digest: (version === 'v1' ? 'a' : 'b').repeat(64), html: '<p>First paragraph</p><p>Last paragraph</p>',
  },
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date', 'performance'] })
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
  api.readingStatus.mockResolvedValue({ required: true })
  api.startReading.mockImplementation(() => Promise.resolve(attempt('v1')))
  api.confirmReading.mockResolvedValue({})
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(() => {
  app?.unmount()
  app = undefined
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

function button(label: string): HTMLButtonElement {
  const target = [...host.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === label)
  if (!target) throw new Error(`Missing button ${label}`)
  return target
}
const confirm = () => button(t('academic.faq.confirm'))

function scrollToEnd() {
  const text = host.querySelector<HTMLElement>('.faq-text')!
  text.scrollTop = 800
  text.dispatchEvent(new Event('scroll'))
  return nextTick()
}

async function flush() {
  for (let index = 0; index < 5; index++) await nextTick()
}

async function mount() {
  const open = ref(true)
  app = createApp({ setup: () => () => h(FaqReadingDialog, {
    open: open.value,
    onConfirmed: confirmed,
    onClose: () => { open.value = false },
  }) }).use(i18n)
  app.mount(host)
  await flush()
  return open
}

it('requires both twenty seconds and the end of the active document', async () => {
  await mount()
  expect(host.querySelector('.faq-text')?.getAttribute('dir')).toBe('rtl')
  await vi.advanceTimersByTimeAsync(19_999)
  expect(confirm().disabled).toBe(true)
  await vi.advanceTimersByTimeAsync(1)
  expect(confirm().disabled).toBe(true)
  await scrollToEnd()
  expect(confirm().disabled).toBe(false)
  confirm().click()
  await flush()
  expect(api.confirmReading).toHaveBeenCalledOnce()
  expect(api.confirmReading).toHaveBeenCalledWith('review-faq', {
    version: 'v1', locale: 'ar-EG', digest: 'a'.repeat(64), scrolled_to_end: true,
  }, expect.any(AbortSignal))
  expect(confirmed).toHaveBeenCalledOnce()
})

it('starts the clock and scroll check again when the version changes', async () => {
  api.confirmReading.mockRejectedValueOnce(new ApiError('reading_version_changed', false, 409))
  await mount()
  await scrollToEnd()
  await vi.advanceTimersByTimeAsync(20_000)
  api.startReading.mockImplementationOnce(() => Promise.resolve(attempt('v2')))
  confirm().click()
  await flush()
  expect(host.textContent).toContain(t('academic.faq.changed'))
  expect(host.querySelector('.faq-text')?.getAttribute('aria-label')).toBe('FAQ v2')
  expect(confirmed).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(confirm().disabled).toBe(true)
  await scrollToEnd()
  confirm().click()
  await flush()
  expect(api.confirmReading.mock.lastCall?.[1]).toMatchObject({ version: 'v2', digest: 'b'.repeat(64) })
  expect(confirmed).toHaveBeenCalledOnce()
})

it('waits again on too early without discarding the end of the same document', async () => {
  api.confirmReading.mockRejectedValueOnce(new ApiError('reading_too_early', false, 409))
  await mount()
  await scrollToEnd()
  await vi.advanceTimersByTimeAsync(20_000)
  confirm().click()
  await flush()
  expect(host.textContent).toContain(t('academic.faq.tooEarly'))
  expect(confirm().disabled).toBe(true)
  await vi.advanceTimersByTimeAsync(3000)
  expect(confirm().disabled).toBe(false)
  confirm().click()
  await flush()
  expect(api.startReading).toHaveBeenCalledOnce()
  expect(confirmed).toHaveBeenCalledOnce()
})

it('continues when another session has already confirmed the document', async () => {
  api.confirmReading.mockRejectedValueOnce(new ApiError('reading_not_required', false, 409))
  await mount()
  await scrollToEnd()
  await vi.advanceTimersByTimeAsync(20_000)
  confirm().click()
  await flush()
  expect(confirmed).toHaveBeenCalledOnce()
})

it('does not start an attempt when the status requires no reading', async () => {
  api.readingStatus.mockResolvedValueOnce({ required: false })
  await mount()
  expect(api.startReading).not.toHaveBeenCalled()
  expect(confirmed).toHaveBeenCalledOnce()
})

it('does not continue publication when the dialog closes during confirmation', async () => {
  let complete!: () => void
  api.confirmReading.mockImplementationOnce(() => new Promise<void>((resolve) => { complete = resolve }))
  const open = await mount()
  await scrollToEnd()
  await vi.advanceTimersByTimeAsync(20_000)
  confirm().click()
  const signal = api.confirmReading.mock.lastCall?.[2]
  button(t('common.cancel')).click()
  await flush()
  complete()
  await flush()
  expect(open.value).toBe(false)
  expect(signal?.aborted).toBe(true)
  expect(confirmed).not.toHaveBeenCalled()
})

it('lists the questions and moves reading and focus to the one chosen', async () => {
  api.startReading.mockImplementationOnce(() => Promise.resolve({
    ...attempt('v1'),
    document: { ...attempt('v1').document, html: '<h2>One</h2><p>a</p><h2>Two</h2><p>b</p><h2>Three</h2><p>c</p>' },
  }))
  await mount()
  const contents = host.querySelector('nav')!
  expect(contents.getAttribute('aria-label')).toBe(t('academic.faq.contents'))
  expect(contents.getAttribute('dir')).toBe('rtl')
  const items = [...contents.querySelectorAll('button')]
  expect(items.map((item) => item.textContent?.replace(/\s+/g, ''))).toEqual(['1One', '2Two', '3Three'])
  items[2]!.click()
  await nextTick()
  expect(document.activeElement?.textContent).toBe('Three')
  expect(items[2]!.getAttribute('aria-current')).toBe('location')
  expect(items.filter((item) => item.hasAttribute('aria-current'))).toHaveLength(1)
  // Jumping does not count as reading: the end and the time are still required.
  expect(confirm().disabled).toBe(true)
})
