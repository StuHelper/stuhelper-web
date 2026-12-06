import { inject, type InjectionKey } from 'vue'
import { sessionFetch } from '@stuhelper/sdk/transport/browser'

export { sessionFetch }

/**
 * A host can supply its own authenticated transport at bootstrap. Every request
 * obtains current credentials from it; pages never persist tokens or turn
 * provider passwords into application identities.
 */
export const hostFetchKey: InjectionKey<typeof fetch> = Symbol('hostFetch')

export function useHostFetch(): typeof fetch {
  return inject(hostFetchKey, sessionFetch)
}
