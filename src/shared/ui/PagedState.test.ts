// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { i18n } from '../../app/i18n'
import PagedState from './PagedState.vue'

it('resumes an empty intermediate page without announcing an empty result or restarting the list', async () => {
  const more = vi.fn()
  const reload = vi.fn()
  const failed = ref(false)
  const host = document.createElement('div')
  const app = createApp(() => h(PagedState, {
    count: 0, status: failed.value ? 'error' : 'ready', error: failed.value ? 'network' : '',
    next: 'second', appending: false, emptyText: 'No results', onMore: more, onRetry: reload,
  })).use(i18n)
  app.mount(host)
  try {
    expect(host.textContent).not.toContain('No results')
    host.querySelector('button')!.click()
    failed.value = true
    await nextTick()
    host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click()
    expect(more).toHaveBeenCalledTimes(2)
    expect(reload).not.toHaveBeenCalled()
  } finally {
    app.unmount()
  }
})
