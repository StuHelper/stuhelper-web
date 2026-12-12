import { computed } from 'vue'
import { useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes, useBatchers } from '../../shared/query'
import type { Favorite } from './api'

export function useFavoriteTitles(items: () => Favorite[]) {
  const batchers = useBatchers()
  // Only resolve catalog entries without a stored snapshot. A lookup belongs to the
  // current school and account, even when another school uses the same target id.
  const missingTitles = computed(() => items()
    .filter(row => row.kind !== 'resource' && !row.title)
    .map(row => row.target_id).sort())
  return useScopedQuery(
    scope => [...queryKeys.catalog.all(scope), 'favorite-titles', missingTitles.value],
    async () => {
      const ids = missingTitles.value
      const results = await Promise.allSettled(ids.map(id => batchers.catalogObject(id)))
      const names = new Map<string, string>()
      results.forEach((result, index) => {
        if (result.status === 'fulfilled' && result.value?.name) names.set(ids[index]!, result.value.name)
      })
      return names
    },
    { keepData: true, enabled: computed(() => missingTitles.value.length > 0), staleTime: staleTimes.detail },
  )
}
