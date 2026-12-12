// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { VueQueryPlugin } from '@tanstack/vue-query'
import { i18n } from '../../app/i18n'
import { createWebQueryClient } from '../../shared/query'
import { ApiError } from '../../shared/api/errors'
import type { Composer, Result, ReviewInput } from './api'
import ReviewEditor from './ReviewEditor.vue'

const composer = vi.hoisted(() => vi.fn<({ term_id }: { term_id?: string }) => Promise<Composer>>())
const publish = vi.hoisted(() => vi.fn<(input: ReviewInput, key: string) => Promise<Result>>())
vi.mock('./api', async (original) => ({ ...await original<typeof import('./api')>(), useAcademic: () => ({
  composer,
  publish,
  lookup: async (ids: string[]) => new Map(ids.map(id => [id, { name: id }])),
}) }))
const readingStatus = vi.fn(async () => ({ required: false }))
vi.mock('../legal/api', async (original) => ({ ...await original<typeof import('../legal/api')>(), useLegalApi: () => ({ readingStatus }) }))
vi.mock('./FaqReadingDialog.vue', () => ({
  default: {
    emits: ['close'],
    setup: (_props: unknown, { emit }: { emit: (event: 'close') => void }) =>
      () => h('button', { type: 'button', 'data-close-faq': '', onClick: () => emit('close') }, 'Close FAQ'),
  },
}))
vi.mock('../verification/api', () => ({ useVerification: () => ({ schoolData: async () => ({ state: 'inactive' }) }) }))
vi.mock('../../shared/session', async (original) => ({ ...await original<typeof import('../../shared/session')>(), useSession: () => ({ state: { value: 'member' } }) }))
let leaveMessage: () => string
vi.mock('../../shared/composables/leave', () => ({ useLeaveGuard: (message: () => string) => { leaveMessage = message } }))

let app: App
afterEach(() => { app.unmount(); composer.mockReset(); publish.mockReset(); readingStatus.mockReset(); readingStatus.mockImplementation(async () => ({ required: false })); vi.restoreAllMocks() })

function answer(term = ''): Composer {
  return {
    allowed: !!term, state: term ? 'ready' : 'choose_term', identity: 'choice', requirements: [], rule_version: '1',
    terms: [
      { id: 'autumn', name: 'Autumn', term_order_key: 20233, enrolled: true },
      { id: 'spring', name: 'Spring', term_order_key: 20241, enrolled: true },
    ],
    teachers: term ? [{ id: term + '-own', enrolled: true }, { id: term + '-other', enrolled: false }] : [],
  }
}

function pauseComposer() {
  let resume!: (value: Composer) => void
  const waiting = new Promise<Composer>(resolve => { resume = resolve })
  composer.mockImplementationOnce(() => waiting)
  return resume
}

function createEditor(targetId: string, queryClient = createWebQueryClient()) {
  composer.mockImplementation(async query => answer(query.term_id))
  const root = document.createElement('div')
  const editor = createApp(ReviewEditor, { kind: 'course', targetId, schoolId: 'school' }).use(i18n).use(VueQueryPlugin, { queryClient })
  editor.mount(root)
  return { editor, root }
}

function mount() {
  const { editor, root } = createEditor('course')
  app = editor
  return (value: string) => root.querySelector<HTMLInputElement>(`input[value="${value}"]`)
}

async function mountEditor() {
  const choice = mount()
  await vi.waitFor(() => expect(choice('autumn')).toBeTruthy())
  choice('autumn')!.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(choice('autumn-other')).toBeTruthy())
  return choice
}

it('selects only enrolled teachers after the author chooses a term', async () => {
  const choice = await mountEditor()
  expect(choice('autumn-own')?.checked).toBe(true)
  expect(choice('autumn-other')?.checked).toBe(false)
})

it('keeps current teacher choices visible during a visibility recheck', async () => {
  const choice = await mountEditor()
  const resume = pauseComposer()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const calls = composer.mock.calls.length
  document.dispatchEvent(new Event('visibilitychange'))
  await nextTick()
  expect(composer).toHaveBeenCalledTimes(calls + 1)
  expect(choice('autumn-own')?.checked).toBe(true)
  expect(choice('autumn-other')?.checked).toBe(false)
  resume({ ...answer('autumn'), teachers: [{ id: 'replacement', enrolled: false }] })
  await vi.waitFor(() => expect(choice('replacement')).toBeTruthy())
})

it('hides previous teachers while waiting for the newly selected term', async () => {
  const choice = await mountEditor()
  const resume = pauseComposer()
  choice('spring')!.dispatchEvent(new Event('change'))
  await nextTick()
  expect(composer.mock.lastCall?.[0].term_id).toBe('spring')
  expect(choice('autumn-own')).toBeNull()
  expect(choice('autumn-other')).toBeNull()
  expect(choice('spring-own')).toBeNull()
  resume(answer('spring'))
  await vi.waitFor(() => expect(choice('spring-own')?.checked).toBe(true))
  expect(choice('autumn-own')).toBeNull()
})

it('keeps the teacher field in place with a loading message while a term loads', async () => {
  const choice = await mountEditor()
  const root = choice('autumn')!.closest('form')!
  const resume = pauseComposer()
  choice('spring')!.dispatchEvent(new Event('change'))
  await nextTick()
  expect(root.textContent).toContain(i18n.global.t('academic.editor.teachersLoading'))
  expect(root.textContent).toContain(i18n.global.t('academic.editor.teacher'))
  resume(answer('spring'))
  await vi.waitFor(() => expect(choice('spring-own')).toBeTruthy())
  expect(root.textContent).not.toContain(i18n.global.t('academic.editor.teachersLoading'))
})

it('starts from the latest enrolled term and its enrolled teachers', async () => {
  const choice = mount()
  await vi.waitFor(() => expect(choice('spring')?.checked).toBe(true))
  await vi.waitFor(() => expect(choice('spring-own')?.checked).toBe(true))
  expect(choice('spring-other')?.checked).toBe(false)
})

it('closing the FAQ retains the evaluation text, term and ratings', async () => {
  publish.mockRejectedValue(new ApiError('review_faq_confirmation_required', false, 409))
  const choice = await mountEditor()
  const form = choice('autumn')!.closest('form')!
  const title = form.querySelector<HTMLInputElement>('input[maxlength]')!
  const body = form.querySelector<HTMLTextAreaElement>('textarea')!
  const ratings = [...form.querySelectorAll<HTMLInputElement>('input[name^="rating-"][value="4"]')]
  for (const rating of ratings) {
    rating.dispatchEvent(new Event('change'))
    await nextTick()
  }
  title.value = 'Review title'
  title.dispatchEvent(new Event('input'))
  body.value = 'Review body entered before the FAQ appeared.'
  body.dispatchEvent(new Event('input'))
  await nextTick()
  expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false)
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(form.querySelector('[data-close-faq]')).toBeTruthy())
  form.querySelector<HTMLButtonElement>('[data-close-faq]')!.click()
  await nextTick()
  expect(form.querySelector('[data-close-faq]')).toBeNull()
  expect(title.value).toBe('Review title')
  expect(body.value).toBe('Review body entered before the FAQ appeared.')
  expect(choice('autumn')?.checked).toBe(true)
  expect(ratings).toHaveLength(5)
  expect(ratings.every(rating => rating.checked)).toBe(true)
  expect(publish).toHaveBeenCalledOnce()
})

it('opens the FAQ as soon as a course review editor opens for an author who has not read it', async () => {
  readingStatus.mockImplementation(async () => ({ required: true }))
  const choice = mount()
  await vi.waitFor(() => expect(choice('autumn')).toBeTruthy())
  const form = choice('autumn')!.closest('form')!
  await vi.waitFor(() => expect(form.querySelector('[data-close-faq]')).toBeTruthy())
  expect(readingStatus).toHaveBeenCalledOnce()
  // Closing it unread leaves the editor usable and sends nothing.
  form.querySelector<HTMLButtonElement>('[data-close-faq]')!.click()
  await nextTick()
  expect(form.querySelector('[data-close-faq]')).toBeNull()
  expect(publish).not.toHaveBeenCalled()
})

it('does not open the FAQ on open for an author who has already read it', async () => {
  const choice = mount()
  await vi.waitFor(() => expect(choice('autumn')).toBeTruthy())
  await vi.waitFor(() => expect(readingStatus).toHaveBeenCalledOnce())
  await nextTick()
  expect(choice('autumn')!.closest('form')!.querySelector('[data-close-faq]')).toBeNull()
})

it('guards only author changes after enrollment defaults and visibility rechecks', async () => {
  const choice = mount()
  await vi.waitFor(() => expect(choice('spring-own')?.checked).toBe(true))
  expect(leaveMessage()).toBe('')
  const body = choice('spring')!.closest('form')!.querySelector('textarea')!
  const template = body.value
  body.value = 'Authored text'
  body.dispatchEvent(new Event('input'))
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  document.dispatchEvent(new Event('visibilitychange'))
  await nextTick()
  expect(leaveMessage()).toBe(i18n.global.t('common.leaveUnsaved'))
  body.value = template
  body.dispatchEvent(new Event('input'))
  await nextTick()
  expect(leaveMessage()).toBe('')
})

it('shares a pending FAQ status query across simultaneous course editors', async () => {
  let finish!: (value: { required: boolean }) => void
  readingStatus.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const queryClient = createWebQueryClient()
  const first = createEditor('first', queryClient)
  app = first.editor
  const second = createEditor('second', queryClient)
  try {
    await nextTick()
    expect(readingStatus).toHaveBeenCalledOnce()
    finish({ required: true })
    await vi.waitFor(() => {
      expect(first.root.querySelector('[data-close-faq]')).toBeTruthy()
      expect(second.root.querySelector('[data-close-faq]')).toBeTruthy()
    })
  } finally {
    second.editor.unmount()
  }
})
