// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { createApp, h, ref, type App } from 'vue'
import { useCopyGuard } from './protection'

let app: App | undefined
const host = document.createElement('div')
afterEach(() => { app?.unmount(); app = undefined })

it('blocks copying review text and preserves copy and paste in the inline editor', () => {
  app = createApp({
    setup() {
      const element = ref<HTMLElement>()
      useCopyGuard(element)
      return () => h('article', { ref: element }, [
        h('div', { id: 'review-body' }, 'Reader-visible review'),
        h('form', { class: 'editor' }, [h('textarea', { id: 'reply-body' })]),
      ])
    },
  })
  app.mount(host)
  const review = host.querySelector('#review-body')!
  const editor = host.querySelector('#reply-body')!
  const dispatch = (element: Element, type: string) => element.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))

  for (const type of ['copy', 'cut', 'contextmenu', 'dragstart', 'selectstart']) {
    expect(dispatch(review, type)).toBe(false)
    expect(dispatch(editor, type)).toBe(true)
  }
  expect(dispatch(editor, 'paste')).toBe(true)
  app.unmount()
  app = undefined
  expect(dispatch(review, 'copy')).toBe(true)
})
