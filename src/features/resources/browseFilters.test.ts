// @vitest-environment happy-dom
import { VueQueryPlugin } from '@tanstack/vue-query'
import { expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { usePageFilters } from '../../shared/pageFilters'
import { i18n } from '../../app/i18n'
import { batchersKey, createWebQueryClient } from '../../shared/query'
import type { ResourcesApi } from './api'
import { browseFilterKeys, useBrowseFilters } from './browseFilters'

const replace = vi.hoisted(() => vi.fn())
vi.mock('vue-router', async original => ({
  ...await original<typeof import('vue-router')>(),
  useRoute: () => ({ path: '/resources', query: { category: 'notes', attrs: '{"year":{"number":2026}}', course: 'course', dir: 'folder' } }),
  useRouter: () => ({ currentRoute: { value: { path: '/resources' } }, replace }),
}))
vi.mock('../account/access', async original => ({
  ...await original<typeof import('../account/access')>(), useCampusId: () => ref('school'),
}))
vi.mock('../academic/api', () => ({ useAcademic: () => ({ recentCourses: async () => ({ items: [] }) }) }))

it('restores deep-linked category fields when opening filters and clears them only on a category change', async () => {
  const api = { capabilities: async () => ({ allowed_types: [] }), categories: async () => [] }
  let filters!: ReturnType<typeof useBrowseFilters>
  const changed = vi.fn()
  const app = createApp({
    setup() {
      const page = usePageFilters(browseFilterKeys)
      const replace = page.replace
      page.replace = updates => { changed(updates); replace(updates) }
      filters = useBrowseFilters(api as unknown as ResourcesApi, page)
      return () => h('div')
    },
  }).use(i18n).use(VueQueryPlugin, { queryClient: createWebQueryClient() })
  app.provide(batchersKey, { catalogObject: async () => null, publicProfile: async () => null, courseSummary: async () => null, teacherSummary: async () => null, reset: () => {} })
  app.mount(document.createElement('div'))
  try {
    filters.openFilters()
    await nextTick()
    expect(filters.draftFields.value).toEqual({ year: { number: 2026 } })
    filters.draft.category = 'lectures'
    await nextTick()
    expect(filters.draftFields.value).toEqual({})
    filters.draft.course = 'another'
    filters.applyFilters()
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ course_id: 'another', dir: undefined }))
    expect(replace).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ query: { category: 'lectures', course: 'another' } }))
  } finally {
    app.unmount()
  }
})
