// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App, type Slots } from 'vue'
import { VueQueryPlugin } from '@tanstack/vue-query'
import { i18n } from '../../app/i18n'
import { createWebQueryClient } from '../../shared/query'
import ReviewLauncher from './ReviewLauncher.vue'

const api = vi.hoisted(() => ({ directory: vi.fn(), recentCourses: vi.fn(), myEntries: vi.fn() }))
vi.mock('./api', () => ({ useAcademic: () => api }))
vi.mock('./ownCourses', () => ({ loadOwnCourses: () => Promise.resolve({ state: 'off' }) }))
vi.mock('./courseCard', () => ({ cardFromDirectory: (row: unknown) => row, cardsByIds: () => Promise.resolve(new Map()) }))
vi.mock('../verification/api', () => ({ useVerification: () => ({}) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }), RouterLink: { setup: (_: unknown, { slots }: { slots: Slots }) => () => h('a', slots.default?.()) } }))
vi.mock('../../shared/ui/SheetDialog.vue', () => ({
  default: {
    props: ['open'],
    emits: ['close'],
    setup: (props: { open: boolean }, { slots, emit }: { slots: Slots; emit: (event: 'close') => void }) =>
      () => props.open ? h('section', { role: 'dialog' }, [h('button', { class: 'close', onClick: () => emit('close') }), slots.default?.()]) : null,
  },
}))

let app: App | undefined
let host: HTMLElement

beforeEach(() => {
  vi.useFakeTimers()
  api.recentCourses.mockResolvedValue({ items: [] })
  api.directory.mockResolvedValue({ items: [] })
  host = document.createElement('div')
  document.body.append(host)
  app = createApp(ReviewLauncher, { variant: 'bar' }).use(i18n).use(VueQueryPlugin, { queryClient: createWebQueryClient() })
  app.mount(host)
})

afterEach(() => {
  app?.unmount()
  app = undefined
  host.remove()
  vi.useRealTimers()
  vi.resetAllMocks()
})

async function typeSearch(text: string) {
  host.querySelector<HTMLButtonElement>('.launcher-bar')!.click()
  await nextTick()
  const input = host.querySelector<HTMLInputElement>('input[type="search"]')!
  input.value = text
  input.dispatchEvent(new Event('input'))
  await nextTick()
}

it('sends the search once typing pauses', async () => {
  await typeSearch('Algebra')
  await vi.advanceTimersByTimeAsync(300)
  expect(api.directory).toHaveBeenCalledTimes(1)
  expect(api.directory.mock.calls[0]![0]).toMatchObject({ kind: 'course', q: 'Algebra' })
})

it('drops a queued search when the launcher unmounts, for example for another account', async () => {
  await typeSearch('Leftover')
  app!.unmount()
  app = undefined
  await vi.advanceTimersByTimeAsync(1000)
  expect(api.directory).not.toHaveBeenCalled()
})

it('drops a queued search when the dialog closes and aborts a search in flight', async () => {
  await typeSearch('Leftover')
  host.querySelector<HTMLButtonElement>('.close')!.click()
  await nextTick()
  await vi.advanceTimersByTimeAsync(1000)
  expect(api.directory).not.toHaveBeenCalled()

  let signal: AbortSignal | undefined
  api.directory.mockImplementation((_query: unknown, given: AbortSignal) => { signal = given; return new Promise(() => undefined) })
  await typeSearch('In flight')
  await vi.advanceTimersByTimeAsync(300)
  expect(signal?.aborted).toBe(false)
  app!.unmount()
  app = undefined
  expect(signal?.aborted).toBe(true)
})
