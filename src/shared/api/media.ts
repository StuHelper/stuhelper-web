import { createCatalogMediaFetch } from '@stuhelper/sdk/transport/browser'

export const mediaFetch = createCatalogMediaFetch(
  () => import.meta.env.VITE_MEDIA_ORIGIN || 'https://media.stuhelper.com',
  true,
)
