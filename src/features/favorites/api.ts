import { FavoritesClient } from '@stuhelper/sdk/favorites'
import { useSdk } from '../../shared/session'

export type { Favorite, FavoriteKind, FavoriteSort, Folder } from '@stuhelper/sdk/favorites'

export function useFavoritesApi() {
  return new FavoritesClient(useSdk().http)
}
