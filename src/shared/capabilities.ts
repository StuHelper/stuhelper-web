import { computed, inject, ref, type InjectionKey } from 'vue'
import { useRouter } from 'vue-router'
import { getCapabilities } from '../features/platform/api'
import { errorCode } from './api/errors'
import type { Http } from './api/http'

/**
 * Capabilities of the modules this deployment runs. A module that is not
 * enabled hides its entries and pages; the server still rejects its requests.
 * The list is read once per page load and does not depend on the account.
 */
export function createCapabilities(http: Http) {
  const names = ref<ReadonlySet<string>>(new Set())
  const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const failure = ref('')
  let pending: Promise<void> | undefined

  function load() {
    pending ??= (async () => {
      status.value = 'loading'
      failure.value = ''
      try {
        names.value = new Set((await getCapabilities(http)).capabilities)
        status.value = 'ready'
      } catch (error) {
        failure.value = errorCode(error)
        status.value = 'error'
      } finally {
        pending = undefined
      }
    })()
    return pending
  }

  // On a failed read, show entries and let the server decide.
  const has = (...required: string[]) => status.value === 'error' || (status.value === 'ready' && required.every(name => names.value.has(name)))
  async function hasCatalog() {
    if (status.value === 'idle' || status.value === 'loading') await load()
    return has(feature.catalog)
  }
  return { status: computed(() => status.value), failure: computed(() => failure.value), has, load, hasCatalog }
}

export const capabilitiesKey: InjectionKey<ReturnType<typeof createCapabilities>> = Symbol('capabilities')

export function useCapabilities() {
  const capabilities = inject(capabilitiesKey)
  if (!capabilities) throw new Error('Capabilities are not installed')
  if (capabilities.status.value === 'idle') void capabilities.load()
  return capabilities
}

/** Capability each optional feature needs, named after the backend module descriptors. */
export const feature = {
  catalog: 'catalog.read',
  communityPosts: 'community.posts.read',
  communityPostsWrite: 'community.posts.write',
  guard: 'guard.read',
  mediaFiles: 'media.files',
  reviews: 'reviews.read',
  reviewsWrite: 'reviews.write',
  resources: 'resources.read',
  resourcesWrite: 'resources.write',
  custody: 'storage.custody',
  favorites: 'favorites.manage',
  groups: 'groups.read',
  membership: 'billing.membership',
  notifications: 'notifications.inbox',
  openPlatform: 'open-platform.data',
  publicProfile: 'profiles.public',
  profileAvatarManagement: 'profiles.avatar-management',
  qq: 'qq-binding.manage',
  qqConnect: 'qq-binding.connect',
  qqProfileAdoption: 'profiles.qq-profile-adoption',
  qqOnebot: 'qq-binding.onebot',
  qqBot: 'qq-binding.bot',
  search: 'search.query',
  unlock: 'billing.resource-unlock',
  wallet: 'billing.wallet',
} as const

/** Whether a link's target page belongs to a module this deployment runs. */
export function useLinkAvailable() {
  const capabilities = useCapabilities()
  const router = useRouter()
  return (to: string) => {
    const required = router.resolve(to).meta.capability
    return !required || capabilities.has(...required)
  }
}
