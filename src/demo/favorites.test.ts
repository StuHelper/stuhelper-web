import { expect, it } from 'vitest'
import { FavoritesApi } from '../features/favorites/api'
import { Http } from '../shared/api/http'
import { favoritesRoute } from './favorites'

it('distinguishes name and revision conflicts and resets the default folder in the demo', async () => {
  const api = new FavoritesApi(new Http(async (input, init) => {
    const url = new URL(String(input), 'https://stuhelper.test')
    return await favoritesRoute(url.pathname.replace('/api/v1', ''), init?.method ?? 'GET', url, init, true) ?? new Response(null, { status: 404 })
  }))
  const folders = await api.allFolders()
  const defaultFolder = folders.find((folder) => folder.is_default)
  const named = folders.find((folder) => !folder.is_default)
  if (!defaultFolder || !named) throw new Error('The demo requires a default folder and a named folder')
  await expect(api.renameFolder(defaultFolder.id, { revision: defaultFolder.revision, name: named.name }, 'taken')).rejects.toMatchObject({ details: { reason: 'folder_name_conflict' } })
  const renamed = await api.renameFolder(defaultFolder.id, { revision: defaultFolder.revision, name: '  Café  ' }, 'rename')
  expect(renamed.name).toBe('Café')
  await expect(api.renameFolder(defaultFolder.id, { revision: defaultFolder.revision, name: '' }, 'stale')).rejects.toMatchObject({ details: { reason: 'revision_conflict' } })
  await expect(api.renameFolder(defaultFolder.id, { revision: renamed.revision, name: '' }, 'reset')).resolves.toMatchObject({ name: '', revision: renamed.revision + 1 })
})
