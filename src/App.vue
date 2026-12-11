<script setup lang="ts">
import { ConfigProvider, TooltipProvider } from 'reka-ui'
import { useQueryClient } from '@tanstack/vue-query'
import { computed, nextTick, provide, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterView, useRoute } from 'vue-router'
import { localeReady } from './app/i18n'
import AppLayout from './app/layout/AppLayout.vue'
import FavoriteMoveDialog from './features/favorites/FavoriteMoveDialog.vue'
import { moveTarget } from './features/favorites/state'
import GuardChallengeDialog from './features/guard/GuardChallengeDialog.vue'
import ConfirmHost from './shared/ui/ConfirmHost.vue'
import AccessPanel from './features/account/AccessPanel.vue'
import NotFoundView from './features/home/NotFoundView.vue'
import { useCapabilities } from './shared/capabilities'
import { useAccess, useCampusId } from './features/account/access'
import { useGuard } from './shared/guard'
import { clearScopeQueries, clearSummaryPreviews, resetAccountCache, useBatchers } from './shared/query'
import { useSession } from './shared/session'
import { accountScopeKey, identityOf, useAccountScope } from './app/accountScope'
import { answerConfirm } from './shared/ui/confirm'

const route = useRoute()
const { locale } = useI18n()
const access = useAccess()
const session = useSession()
const guard = useGuard()
const batchers = useBatchers()
const queryClient = useQueryClient()

watch(() => session.session.value?.profile.id, () => { moveTarget.value = undefined })
// When the member a page shows is no longer the current account (another member, sign-out,
// a consent session), the routed page and other holders of personal input remount: their
// dialogs, drawers, forms, records and in-flight requests belong to the previous account.
// A refresh of the same account keeps them (see accountScope.ts).
const accountScope = useAccountScope(() => identityOf(session.state.value, session.session.value?.profile.id))
provide(accountScopeKey, accountScope)
watch(accountScope, () => answerConfirm(false))
// A new resource becoming its saved edit page is one continuing form, so its chosen file survives.
const pathKey = ref(0)
watch(() => route.path, (_, from) => {
  if (route.meta.remountOnPath && route.meta.continuesFrom !== from) pathKey.value++
})
const campus = useCampusId()
const cacheScopeTuple = computed(() => ({
  principalId: session.session.value?.profile.id ?? null,
  schoolId: campus.value || session.session.value?.content_school_id || null,
  accessState: access.state.value,
}))
const scopeResetVersion = ref(0)
const pageKey = computed(() => [accountScope.value, cacheScopeTuple.value.schoolId ?? '', scopeResetVersion.value, pathKey.value].join('|'))
// List pages stay alive behind their detail pages: going back shows the same rows, filters,
// expanded sections and scroll position without reading them again. Only these components are
// cached, so forms holding passwords or unsent input are never kept in memory.
const keptPages = ['DirectoryView', 'BrowseView', 'SearchView', 'PopularView', 'CommunityView']
const kept = ref(keptPages)
watch(cacheScopeTuple, async (next, prev) => {
  if (!prev) return
  const principalChanged = next.principalId !== prev.principalId
  const accessRevoked = prev.accessState === 'verified' && next.accessState !== 'verified' && next.accessState !== 'loading'
  const schoolChanged = next.schoolId !== prev.schoolId
  if (!principalChanged && !accessRevoked && !schoolChanged) return
  if (principalChanged || accessRevoked) {
    guard?.clearPass()
    batchers.reset()
    clearSummaryPreviews()
    void resetAccountCache(queryClient)
    if (accessRevoked && !principalChanged) scopeResetVersion.value++
  } else if (schoolChanged) {
    guard?.clearPass()
    batchers.reset()
    clearSummaryPreviews({ principalId: prev.principalId, schoolId: prev.schoolId })
    void clearScopeQueries(queryClient, { principalId: prev.principalId, schoolId: prev.schoolId })
  }
  kept.value = []
  await nextTick()
  kept.value = keptPages
})

const capabilities = useCapabilities()
// An optional module that this deployment does not run shows as unavailable;
// the page waits until the module list is known so it sends no request first.
const required = computed(() => route.meta.capability ?? [])
const waiting = computed(() => required.value.length > 0 && (capabilities.status.value === 'idle' || capabilities.status.value === 'loading'))
const missing = computed(() => required.value.length > 0 && !waiting.value && !capabilities.has(...required.value))
const blocked = computed(() => (route.meta.access === 'verified' && access.state.value !== 'verified') || (route.meta.access === 'member' && session.state.value !== 'member'))
</script>

<template>
  <ConfigProvider :dir="locale === 'ar-EG' ? 'rtl' : 'ltr'">
    <TooltipProvider :delay-duration="250">
      <AppLayout v-if="localeReady">
        <NotFoundView
          v-if="missing"
          disabled
        />
        <template v-else-if="waiting" />
        <AccessPanel
          v-else-if="blocked"
          gate
        />
        <RouterView
          v-else
          v-slot="{ Component, route: current }"
        >
          <KeepAlive
            :include="kept"
            :max="8"
          >
            <component
              :is="Component"
              :key="current.meta.keepAlive ? `${accountScope}|${cacheScopeTuple.schoolId ?? ''}|${current.path}` : pageKey"
            />
          </KeepAlive>
        </RouterView>
      </AppLayout>
      <FavoriteMoveDialog
        v-if="moveTarget && moveTarget.profileId === session.session.value?.profile.id"
        :key="moveTarget.item.id"
        :item="moveTarget.item"
        @close="moveTarget = undefined"
      />
      <ConfirmHost />
      <GuardChallengeDialog />
    </TooltipProvider>
  </ConfigProvider>
</template>
