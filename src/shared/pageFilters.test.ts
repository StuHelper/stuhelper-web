// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import { createRouter, createWebHistory, RouterView } from 'vue-router'
import { usePageFilters, useUrlParam, withFilters } from './pageFilters'

const keys = ['q', 'department', 'sort'] as const

async function mount(url: string) {
  let page!: ReturnType<typeof usePageFilters<(typeof keys)[number]>>
  let tab!: ReturnType<typeof useUrlParam>
  const Page = defineComponent({
    setup: () => {
      page = usePageFilters(keys, { defaults: { sort: 'popular' } })
      tab = useUrlParam('tab', 'reviews')
      return () => h('div')
    },
  })
  const router = createRouter({
    history: createWebHistory(),
    routes: [
      { path: '/courses', component: Page },
      { path: '/other', component: Page },
    ],
  })
  const app = createApp(RouterView)
  app.use(router)
  await router.replace(url)
  await router.isReady()
  app.mount(document.createElement('div'))
  return { page, tab, router, app }
}

describe('URL query page filters (URL-STATE-01)', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/')
  })

  it('reads canonical ?dept= and legacy ?department= from URL query without touching history.state', async () => {
    const first = await mount('/courses?dept=cs&q=algo&lang=en-US#anchor-1')
    expect(first.page.values.value).toEqual({ q: 'algo', department: 'cs', sort: 'popular' })
    expect(window.location.search).toBe('?dept=cs&q=algo&lang=en-US')
    expect(window.location.hash).toBe('#anchor-1')
    expect((window.history.state as { filters?: unknown } | null)?.filters).toBeUndefined()
    first.app.unmount()

    const legacy = await mount('/courses?department=math')
    expect(legacy.page.values.value.department).toBe('math')
    legacy.app.unmount()
  })

  it('writes normalized sorted ?query parameters, omits defaults, and preserves unrelated params and #hash', async () => {
    const { page, app } = await mount('/courses?lang=zh-CN#sec-2')
    page.replace({ q: 'linear', department: 'math', sort: 'popular' })
    await new Promise((resolve) => setTimeout(resolve))
    expect(page.values.value).toEqual({ q: 'linear', department: 'math', sort: 'popular' })
    expect(window.location.search).toBe('?dept=math&lang=zh-CN&q=linear')
    expect(window.location.hash).toBe('#sec-2')
    expect((window.history.state as { filters?: unknown } | null)?.filters).toBeUndefined()

    page.replace({ sort: 'name' })
    await new Promise((resolve) => setTimeout(resolve))
    expect(window.location.search).toBe('?dept=math&lang=zh-CN&q=linear&sort=name')
    app.unmount()
  })

  it('debounces high-frequency search input via replaceDebounced without polluting history stack', async () => {
    vi.useFakeTimers()
    try {
      const { page, app } = await mount('/courses')
      page.replaceDebounced({ q: 'a' })
      page.replaceDebounced({ q: 'al' })
      page.replaceDebounced({ q: 'alg' })
      expect(window.location.search).toBe('')
      await vi.advanceTimersByTimeAsync(260)
      expect(window.location.search).toBe('?q=alg')
      app.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('builds deep-linkable RouteLocationRaw via withFilters without history.state', () => {
    expect(withFilters('/courses', { department: 'cs', q: 'os', empty: '' })).toEqual({
      path: '/courses',
      query: { dept: 'cs', q: 'os' },
    })
    expect(withFilters('/resources', { course_id: 'c-1' })).toEqual({
      path: '/resources',
      query: { course: 'c-1' },
    })
    expect(withFilters('/courses', { q: '' })).toEqual({ path: '/courses' })
  })

  it('syncs single tab param via @vueuse/router useRouteQuery and omits default tab', async () => {
    const { tab, app } = await mount('/courses')
    expect(tab.value).toBe('reviews')
    tab.value = 'teachers'
    await new Promise((resolve) => setTimeout(resolve))
    expect(window.location.search).toBe('?tab=teachers')
    tab.value = 'reviews'
    await new Promise((resolve) => setTimeout(resolve))
    expect(window.location.search).toBe('')
    app.unmount()
  })

  it('does not write into the next page when a delayed change arrives after leaving', async () => {
    const { page, router, app } = await mount('/courses')
    await router.push('/other')
    page.replace({ q: 'late' })
    await new Promise((resolve) => setTimeout(resolve))
    expect(router.currentRoute.value.path).toBe('/other')
    expect(router.currentRoute.value.query.q).toBeUndefined()
    app.unmount()
  })
})
