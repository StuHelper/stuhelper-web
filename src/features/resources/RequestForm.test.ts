// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { VueQueryPlugin } from '@tanstack/vue-query'
import { createWebQueryClient } from '../../shared/query'
import { i18n } from '../../app/i18n'
import { ApiError } from '../../shared/api/errors'
import RequestForm from './RequestForm.vue'
import { clearRequestDrafts } from './requestDraftStore'
import { acceptedRequest, hasRequestDraft, requestDraft, requestDraftPending } from './requestDrafts'

const api = vi.hoisted(() => ({ createRequest: vi.fn() }))
vi.mock('./api', () => ({ useResourcesApi: () => api }))

const t = i18n.global.t
const key = 'appeal:receipt-1:task-1'
const receipt = { id: 'receipt-2', state: 'pending' }
let app: App | undefined
let host: HTMLElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(() => {
  app?.unmount()
  app = undefined
  host.remove()
  clearRequestDrafts()
  vi.resetAllMocks()
})

async function mount(allowNew: boolean) {
  app?.unmount()
  app = createApp({ render: () => h(RequestForm, { resourceId: 'resource-1', previousTaskId: 'task-1', draftKey: key, allowNew }) }).use(i18n).use(VueQueryPlugin, { queryClient: createWebQueryClient() })
  app.mount(host)
  await nextTick()
}
const submitButton = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!
const reason = () => host.querySelector<HTMLTextAreaElement>('textarea')!
async function type(value: string) {
  reason().value = value
  reason().dispatchEvent(new Event('input'))
  await nextTick()
}
async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve()
  await nextTick()
}

it('keeps the typed appeal but sends no new request once the latest receipt no longer allows one', async () => {
  await mount(true)
  await type('The decision missed my licence.')
  expect(submitButton().disabled).toBe(false)
  expect(hasRequestDraft(key)).toBe(true)

  await mount(false)
  expect(reason().value).toBe('The decision missed my licence.')
  expect(submitButton().disabled).toBe(true)
  expect(host.textContent).toContain(t('resources.request.appealClosed'))
  host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
  await flush()
  expect(api.createRequest).not.toHaveBeenCalled()
})

it('retries a write of unknown outcome with its original body and key after eligibility is withdrawn', async () => {
  api.createRequest.mockRejectedValueOnce(new ApiError('network', true)).mockResolvedValueOnce(receipt)
  await mount(true)
  await type('First reason.')
  submitButton().click()
  await flush()
  expect(api.createRequest).toHaveBeenCalledTimes(1)
  expect(requestDraftPending(key)).toBe(true)
  const [firstId, firstBody, firstKey] = api.createRequest.mock.calls[0]!
  expect(firstBody).toMatchObject({ kind: 'appeal', reason: 'First reason.', previous_task_id: 'task-1' })

  // The receipt is read again and no longer allows an appeal: the form returns locked, and the
  // only write it offers is the original one.
  await mount(false)
  expect(submitButton().disabled).toBe(true)
  const retry = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === t('common.retryOriginal'))!
  retry.click()
  await flush()
  expect(api.createRequest).toHaveBeenCalledTimes(2)
  expect(api.createRequest.mock.calls[1]).toEqual([firstId, firstBody, firstKey])
  expect(requestDraftPending(key)).toBe(false)
  expect(host.textContent).toContain(t('resources.request.received'))
})

it('keeps a received appeal as accepted, so the form cannot send it again with a new key', async () => {
  api.createRequest.mockResolvedValue(receipt)
  await mount(true)
  await type('Licence attached.')
  submitButton().click()
  await flush()
  expect(api.createRequest).toHaveBeenCalledTimes(1)
  expect(acceptedRequest(key)).toEqual(receipt)
  expect(hasRequestDraft(key)).toBe(false)
  // Only the receipt stays: the typed text is released and no field shows it.
  expect(requestDraft(key, 'appeal').fields).toMatchObject({ reason: '', contact: '', evidence: '', category: '', enteredId: '' })
  expect(host.querySelector('textarea, input')).toBeNull()

  // Moderation has not picked the appeal up yet, so the receipt may still allow one: the form
  // comes back showing the accepted request, without a submit button.
  await mount(true)
  expect(host.textContent).toContain(t('resources.request.received'))
  expect(host.querySelector('button[type="submit"]')).toBeNull()
  host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
  await flush()
  expect(api.createRequest).toHaveBeenCalledTimes(1)
})

it('records an answer that arrives after the form was closed', async () => {
  let answer: (value: unknown) => void = () => undefined
  api.createRequest.mockReturnValue(new Promise((resolve) => { answer = resolve }))
  await mount(true)
  await type('Sent just before closing.')
  submitButton().click()
  await flush()
  app!.unmount()
  app = undefined
  expect(acceptedRequest(key)).toBeUndefined()
  answer(receipt)
  await flush()
  expect(acceptedRequest(key)).toEqual(receipt)
  expect(requestDraftPending(key)).toBe(false)
  expect(requestDraft(key, 'appeal').fields.reason).toBe('')
})

it('forgets every kept form, accepted ones included, on an account change', () => {
  requestDraft(key, 'appeal').fields.receipt = receipt as never
  requestDraft('appeal:receipt-9:task-9', 'appeal').fields.reason = 'Other'
  expect(acceptedRequest(key)).toEqual(receipt)
  expect(hasRequestDraft('appeal:receipt-9:task-9')).toBe(true)
  clearRequestDrafts()
  expect(acceptedRequest(key)).toBeUndefined()
  expect(hasRequestDraft('appeal:receipt-9:task-9')).toBe(false)
})
