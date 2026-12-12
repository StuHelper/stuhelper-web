// @vitest-environment happy-dom
import { VueQueryPlugin } from '@tanstack/vue-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import { i18n } from '../../app/i18n'
import { createWebQueryClient, queryKeys } from '../../shared/query'
import type { Favorite } from './api'
import FavoriteButton from './FavoriteButton.vue'
import { favoriteOf, rememberFavorite, resetFavorites } from './state'

const api = vi.hoisted(() => ({ add: vi.fn(), remove: vi.fn(), lookup: vi.fn() }))
const toast = vi.hoisted(() => vi.fn())
vi.mock('./api', () => ({ useFavoritesApi: () => api }))
vi.mock('../../shared/capabilities', () => ({ feature: { favorites: 'favorites' }, useCapabilities: () => ({ has: () => true }) }))
vi.mock('../../shared/session', async original => ({
  ...await original<typeof import('../../shared/session')>(),
  useSession: () => ({ state: ref('member'), session: ref({ profile: { id: 'member' } }) }),
}))
vi.mock('../../shared/ui/toast', () => ({ toast }))

const saved = (id: string, revision = 1): Favorite => ({
  id: 'entry-' + id, kind: 'course', target_id: id, title: id, folder_id: 'original', revision, created_at: '2026-12-01T00:00:00Z',
})
let app: App
const target = ref('first')
const host = document.createElement('div')
const queryClient = createWebQueryClient()
const key = queryKeys.favorites.folders({ principalId: null, schoolId: null })
beforeEach(() => {
  target.value = 'first'
  api.add.mockResolvedValue(saved('first'))
  api.remove.mockResolvedValue({ id: 'entry-first', removed: true })
  rememberFavorite('course', 'second', saved('second'))
  queryClient.setQueryData(key, [])
})
afterEach(() => {
  app.unmount()
  queryClient.clear()
  resetFavorites()
  vi.resetAllMocks()
})

async function actAndSwitch(initial: Favorite | null) {
  rememberFavorite('course', 'first', initial)
  app = createApp({ render: () => h(FavoriteButton, { kind: 'course', id: target.value }) })
    .use(i18n).use(VueQueryPlugin, { queryClient })
  app.mount(host)
  host.querySelector('button')!.click()
  await vi.waitFor(() => expect(toast).toHaveBeenCalledOnce())
  target.value = 'second'
  await nextTick()
  return toast.mock.calls[0]![1] as () => void
}

it('undo restores the original course and folder after the same button opens another course', async () => {
  const undo = await actAndSwitch(saved('first'))
  undo()
  await vi.waitFor(() => expect(api.add).toHaveBeenCalledOnce())
  expect(api.add.mock.calls[0]![0]).toEqual({ kind: 'course', target_id: 'first', folder_id: 'original' })
  expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true)
})

it('undo removes only the saved receipt and leaves the newly viewed course alone', async () => {
  const undo = await actAndSwitch(null)
  undo()
  await vi.waitFor(() => expect(favoriteOf('course', 'first')).toBeNull())
  expect(api.remove).toHaveBeenCalledWith('entry-first', { revision: 1 }, expect.any(String))
  expect(favoriteOf('course', 'second')).toEqual(saved('second'))
  expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true)
})

it('an old undo cannot remove a subsequently moved favorite or act after a scope reset', async () => {
  const undo = await actAndSwitch(null)
  rememberFavorite('course', 'first', saved('first', 2))
  undo()
  resetFavorites()
  rememberFavorite('course', 'first', saved('first'))
  undo()
  expect(api.remove).not.toHaveBeenCalled()
})

it('consumes an undo only once while its first write is pending', async () => {
  const undo = await actAndSwitch(null)
  undo()
  undo()
  await vi.waitFor(() => expect(api.remove).toHaveBeenCalledTimes(1))
})
