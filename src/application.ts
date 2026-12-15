import { capabilitiesKey } from './shared/capabilities'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { VueQueryPlugin } from '@tanstack/vue-query'
import App from './App.vue'
import { i18n, prepareLocale } from './app/i18n'
import { createAppRouter } from './app/router'
import { hostFetchKey, sessionFetch } from './shared/api/transport'
import { accessKey, createAccessStore } from './features/account/access'
import { createGuardController, guardKey } from './shared/guard'
import { batchersKey, clearSummaryPreviews, createWebBatchers, createWebQueryClient } from './shared/query'
import { createSessionStore, createWebSdk, deniedKey, sdkKey, sessionKey } from './shared/session'
import { installTheme } from './shared/theme'
import './styles/base.css'
import './styles/components.css'
import './styles/browse.css'

/**
 * Create the Web application. A host may pass its authenticated transport;
 * every business request then obtains current credentials from it.
 */
export function createApplication(fetcher: typeof fetch = sessionFetch) {
  installTheme()
  const pinia = createPinia()
  const queryClient = createWebQueryClient()
  const guard = createGuardController(fetcher)
  const resetCallbacks: Array<() => void> = []
  const session = createSessionStore(fetcher, {
    queryClient,
    guard,
    onClear: () => {
      for (const fn of resetCallbacks) fn()
      clearSummaryPreviews()
    },
  })
  const router = createAppRouter()
  void prepareLocale()
  void session.reload()
  const access = createAccessStore(fetcher, session, guard.coordinator)
  const sdk = createWebSdk(fetcher, {
    guard: guard.coordinator,
    getScopeKey: () => String(session.epoch()),
    onUnavailable: () => session.revalidate(true),
    onDenied: (status) => {
      if (status === 401) session.invalidate()
      else session.revalidate()
      void access.refresh()
    },
  })
  const batchers = createWebBatchers(
    () => sdk,
    () => ({
      principalId: session.session.value?.profile.id ?? null,
      schoolId: access.campus.value?.id || session.session.value?.content_school_id || null,
    }),
  )
  resetCallbacks.push(() => batchers.reset())

  return createApp(App)
    .use(pinia)
    .use(VueQueryPlugin, { queryClient })
    .provide(hostFetchKey, fetcher)
    .provide(guardKey, guard)
    .provide(sessionKey, session)
    .provide(sdkKey, sdk)
    .provide(accessKey, access)
    .provide(capabilitiesKey, access.capabilities)
    .provide(deniedKey, () => void access.refresh())
    .provide(batchersKey, batchers)
    .use(i18n)
    .use(router)
}
