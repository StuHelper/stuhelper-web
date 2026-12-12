// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App, type Slots } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { VueQueryPlugin } from '@tanstack/vue-query'
import { i18n } from '../../app/i18n'
import { createWebQueryClient } from '../../shared/query'
import type { Favorite } from './api'
import { favoriteOf, rememberFavorite, resetFavorites } from './state'
import FavoritesView from './FavoritesView.vue'

const activeScope = ref<{ principalId: string; schoolId: string }>({ principalId: 'acct-a', schoolId: 'school-1' })

const api = vi.hoisted(() => ({
  catalogObject: vi.fn(),
  allFolders: vi.fn(),
  folders: vi.fn(),
  items: vi.fn(),
  remove: vi.fn(),
  move: vi.fn(),
  add: vi.fn(),
  createFolder: vi.fn(),
  renameFolder: vi.fn(),
  deleteFolder: vi.fn(),
  lookup: vi.fn(),
}))

vi.mock('./api', () => ({ useFavoritesApi: () => api }))
vi.mock('../../shared/query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/query')>()
  return {
    ...actual,
    useQueryScope: () => activeScope,
    useBatchers: () => ({
      catalogObject: api.catalogObject,
      favorites: { fetch: vi.fn(async () => null) },
      catalogSummary: { fetch: vi.fn(async () => null) },
      resourceDetail: { fetch: vi.fn(async () => null) },
    }),
  }
})
vi.mock('../account/MeLayout.vue', () => ({
  default: {
    setup: (_props: unknown, { slots }: { slots: Slots }) => () => h('main', slots.default?.()),
  },
}))
vi.mock('reka-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('reka-ui')>()
  return {
    ...actual,
    DropdownMenuRoot: { setup: (_p: unknown, { slots }: { slots: Slots }) => () => h('div', slots.default?.()) },
    DropdownMenuTrigger: { setup: (_p: unknown, { slots }: { slots: Slots }) => () => h('div', slots.default?.()) },
    DropdownMenuPortal: { setup: (_p: unknown, { slots }: { slots: Slots }) => () => h('div', slots.default?.()) },
    DropdownMenuContent: { setup: (_p: unknown, { slots }: { slots: Slots }) => () => h('div', slots.default?.()) },
    DropdownMenuLabel: { setup: (_p: unknown, { slots }: { slots: Slots }) => () => h('div', slots.default?.()) },
    DropdownMenuSeparator: { setup: () => () => h('hr') },
    DropdownMenuItem: {
      emits: ['select'],
      setup: (_p: unknown, { slots, emit }: { slots: Slots; emit: (e: 'select') => void }) => () =>
        h('button', { type: 'button', role: 'menuitem', onClick: () => emit('select') }, slots.default?.()),
    },
  }
})

let app: App | undefined
let host: HTMLElement

beforeEach(() => {
  resetFavorites()
  activeScope.value = { principalId: 'acct-a', schoolId: 'school-1' }
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(() => {
  app?.unmount()
  app = undefined
  host.remove()
  resetFavorites()
  vi.resetAllMocks()
})

async function flush() {
  for (let i = 0; i < 20; i++) await nextTick()
}

it('does not overwrite account B favorite state when account switches during remove cancelQueries', async () => {
  const favA: Favorite = {
    id: 'fav-a',
    kind: 'course',
    target_id: 'course-1',
    title: 'Linear Algebra',
    folder_id: 'default',
    revision: 1,
    created_at: '2026-11-01T00:00:00Z',
  }
  const favB: Favorite = {
    id: 'fav-b',
    kind: 'course',
    target_id: 'course-1',
    title: 'Linear Algebra',
    folder_id: 'default',
    revision: 1,
    created_at: '2026-11-02T00:00:00Z',
  }

  api.allFolders.mockResolvedValue([
    { id: 'default', name: '', is_default: true, revision: 1, item_count: 1, kind_counts: { course: 1, teacher: 0, resource: 0 } },
  ])
  api.items.mockResolvedValue({ items: [favA], next: '' })
  api.remove.mockResolvedValue({ id: favA.id, removed: true })

  rememberFavorite('course', 'course-1', favA)

  const queryClient = createWebQueryClient()
  const realCancel = queryClient.cancelQueries.bind(queryClient)
  let releaseCancel: (() => void) | undefined
  let cancelStarted: (() => void) | undefined
  const cancelEntered = new Promise<void>((resolve) => { cancelStarted = resolve })
  const cancelHold = new Promise<void>((resolve) => { releaseCancel = resolve })

  vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (filters, options) => {
    await realCancel(filters, options)
    cancelStarted?.()
    await cancelHold
  })

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/me/favorites', component: FavoritesView },
      { path: '/courses/id/:id', component: { render: () => h('div') } },
      { path: '/courses', component: { render: () => h('div') } },
    ],
  })
  await router.push('/me/favorites')
  await router.isReady()

  app = createApp(FavoritesView)
    .use(i18n)
    .use(router)
    .use(VueQueryPlugin, { queryClient })
  app.mount(host)
  await flush()

  const removeLabel = i18n.global.t('favorites.remove')
  const removeBtn = Array.from(host.querySelectorAll('button[role="menuitem"]'))
    .find((btn) => btn.textContent?.trim() === removeLabel)
  expect(removeBtn).toBeTruthy()
  removeBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }))

  await cancelEntered

  // Account switches from A to B while A's remove() is suspended at await queryClient.cancelQueries().
  resetFavorites()
  activeScope.value = { principalId: 'acct-b', schoolId: 'school-1' }
  rememberFavorite('course', 'course-1', favB)

  // Resume A's cancelQueries() and verify A does NOT overwrite B's favorite state with null.
  releaseCancel?.()
  await flush()

  expect(favoriteOf('course', 'course-1')).toEqual(favB)
})

it('does not overwrite account B favorite state when account switches after removeFromScopeCaches returns true', async () => {
  const favA: Favorite = {
    id: 'fav-a2',
    kind: 'course',
    target_id: 'course-2',
    title: 'Abstract Algebra',
    folder_id: 'default',
    revision: 1,
    created_at: '2026-11-01T00:00:00Z',
  }
  const favB: Favorite = {
    id: 'fav-b2',
    kind: 'course',
    target_id: 'course-2',
    title: 'Abstract Algebra',
    folder_id: 'default',
    revision: 1,
    created_at: '2026-11-02T00:00:00Z',
  }

  api.allFolders.mockResolvedValue([
    { id: 'default', name: '', is_default: true, revision: 1, item_count: 1, kind_counts: { course: 1, teacher: 0, resource: 0 } },
  ])
  api.items.mockResolvedValue({ items: [favA], next: '' })
  api.remove.mockResolvedValue({ id: favA.id, removed: true })

  rememberFavorite('course', 'course-2', favA)

  const queryClient = createWebQueryClient()
  const realInvalidate = queryClient.invalidateQueries.bind(queryClient)
  let switched = false
  vi.spyOn(queryClient, 'invalidateQueries').mockImplementation((filters, options) => {
    const result = realInvalidate(filters, options)
    if (!switched) {
      switched = true
      // Switch account synchronously during invalidateQueries, AFTER removeFromScopeCaches checked stillSameAccount()
      // and BEFORE the outer await removeFromScopeCaches() resumes.
      resetFavorites()
      activeScope.value = { principalId: 'acct-b', schoolId: 'school-1' }
      rememberFavorite('course', 'course-2', favB)
    }
    return result
  })

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/me/favorites', component: FavoritesView },
      { path: '/courses/id/:id', component: { render: () => h('div') } },
      { path: '/courses', component: { render: () => h('div') } },
    ],
  })
  await router.push('/me/favorites')
  await router.isReady()

  app = createApp(FavoritesView)
    .use(i18n)
    .use(router)
    .use(VueQueryPlugin, { queryClient })
  app.mount(host)
  await flush()

  const removeLabel = i18n.global.t('favorites.remove')
  const removeBtn = Array.from(host.querySelectorAll('button[role="menuitem"]'))
    .find((btn) => btn.textContent?.trim() === removeLabel)
  expect(removeBtn).toBeTruthy()
  removeBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()

  expect(switched).toBe(true)
  expect(favoriteOf('course', 'course-2')).toEqual(favB)
})

it('resolves missing titles in the current school even when the target id is reused', async () => {
  api.allFolders.mockResolvedValue([])
  api.items.mockResolvedValue({ items: [{
    id: 'fav-1', kind: 'course', title: '', target_id: 'course-1',
    folder_id: 'main', revision: 1, created_at: '2026-12-01T00:00:00Z',
  }] })
  api.catalogObject.mockResolvedValueOnce({ name: 'First school' }).mockResolvedValueOnce({ name: 'Second school' })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/me/favorites', component: FavoritesView },
      { path: '/courses/id/:id', component: { render: () => h('div') } },
      { path: '/courses', component: { render: () => h('div') } },
    ],
  })
  await router.push('/me/favorites')
  app = createApp(FavoritesView).use(i18n).use(router).use(VueQueryPlugin, { queryClient: createWebQueryClient() })
  app.mount(host)
  await flush()
  expect(host.textContent).toContain('First school')
  activeScope.value = { principalId: 'acct-a', schoolId: 'school-2' }
  await flush()
  expect(host.textContent).not.toContain('First school')
  expect(host.textContent).toContain('Second school')
  expect(host.querySelector('a.row-title')?.getAttribute('href')).toBe('/courses/id/course-1')
})
