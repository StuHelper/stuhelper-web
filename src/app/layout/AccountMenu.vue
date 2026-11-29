<script setup lang="ts">
import { myCoursesEnabled } from '../features'
import { Bookmark, CalendarDays, Check, CircleAlert, FileText, FolderOpen, Globe, LoaderCircle, LogOut, Monitor, Settings, ShieldCheck } from 'lucide-vue-next'
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuRoot, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from 'reka-ui'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useAccess } from '../../features/account/access'
import SessionNotice from '../../shared/ui/SessionNotice.vue'
import { useSession } from '../../shared/session'
import { useLinkAvailable } from '../../shared/capabilities'
import { setThemeChoice, themeChoice, type ThemeChoice } from '../../shared/theme'
import { toast } from '../../shared/ui/toast'
import { isLocale, localeOptions, setLocale } from '../i18n'

// Frequent personal pages and the account's standing. Everything else lives in
// the personal center. Content links stay hidden until the account may open them.
const { t, locale } = useI18n()
const session = useSession()
const access = useAccess()
const router = useRouter()
const route = useRoute()
const available = useLinkAvailable()
const statusKey = computed(() => ({ verified: 'account.status.verified', unverified: 'account.status.unverified', processing: 'account.status.processing', expired: 'account.status.expired', unavailable: 'me.status.unknown', guest: '', consent: '', loading: '' }[access.state.value]))
const nextStep = computed(() => ({ unverified: 'gate.unverified.action', processing: 'gate.processing.action', expired: 'gate.expired.action' } as Record<string, string>)[access.state.value])
const content = computed(() => [
  ...(myCoursesEnabled ? [{ to: '/me/courses', label: 'courses.title', icon: CalendarDays }] : []),
  { to: '/me/favorites', label: 'account.menu.favorites', icon: Bookmark },
  { to: '/me/reviews', label: 'me.reviews', icon: FileText },
  { to: '/me/resources', label: 'me.resources', icon: FolderOpen },
])

// On the narrowest phones the bar has no room for the appearance and language buttons, so the
// account menu offers both; wider screens keep them in the bar and this part is not rendered.
const narrow = ref(false)
let query: MediaQueryList | undefined
const track = () => { narrow.value = !!query?.matches }
onMounted(() => {
  query = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 480px)') : undefined
  track()
  query?.addEventListener('change', track)
})
onBeforeUnmount(() => query?.removeEventListener('change', track))
const themes: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'account.menu.themeSystem' },
  { value: 'light', label: 'account.menu.themeLight' },
  { value: 'dark', label: 'account.menu.themeDark' },
]
function chooseTheme(value: unknown) {
  if (value === 'system' || value === 'light' || value === 'dark') setThemeChoice(value)
}
async function chooseLocale(value: unknown) {
  if (!isLocale(value)) return
  try { await setLocale(value) } catch { toast(t('errors.network')); return }
  if (route.query.lang !== undefined && route.query.lang !== value) void router.replace({ query: { ...route.query, lang: value } })
}

// Signing out waits for the server, which can take a moment. The avatar turns into a
// busy indicator at once so the click is visibly taken and cannot be sent twice.
const leaving = ref(false)
async function signOut() {
  if (leaving.value) return
  leaving.value = true
  try {
    await session.signOut(false)
  } catch {
    leaving.value = false
    // The personal center shows sign-out failures and offers another try.
    void router.push('/me')
  }
}
</script>

<template>
  <SessionNotice />
  <span
    v-if="leaving"
    class="avatar avatar-busy"
    role="status"
    :aria-label="t('account.signingOut')"
    :title="t('account.signingOut')"
  ><LoaderCircle aria-hidden="true" /></span>
  <DropdownMenuRoot
    v-else-if="session.state.value === 'member' && session.session.value"
    :modal="false"
    :dir="locale === 'ar-EG' ? 'rtl' : 'ltr'"
  >
    <DropdownMenuTrigger
      class="avatar"
      :aria-label="t('nav.account')"
    >
      <span aria-hidden="true">{{ [...session.session.value.profile.nickname][0] || t('nav.account').slice(0, 1) }}</span>
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        class="menu"
        align="end"
        :side-offset="8"
      >
        <DropdownMenuItem as-child>
          <RouterLink
            class="menu-item menu-head"
            to="/me"
          >
            <span class="menu-name truncate">{{ session.session.value.profile.nickname_required && !session.session.value.profile.nickname ? t('profile.nicknameRequired') : session.session.value.profile.nickname }}</span>
            <small v-if="statusKey">{{ t(statusKey) }}</small>
          </RouterLink>
        </DropdownMenuItem>
        <DropdownMenuSeparator class="menu-sep" />
        <template v-if="access.state.value === 'verified'">
          <DropdownMenuItem
            v-for="link in content.filter((item) => available(item.to))"
            :key="link.to"
            as-child
          >
            <RouterLink
              class="menu-item"
              :to="link.to"
            >
              <component
                :is="link.icon"
                aria-hidden="true"
              />{{ t(link.label) }}
            </RouterLink>
          </DropdownMenuItem>
          <DropdownMenuSeparator class="menu-sep" />
        </template>
        <template v-else-if="nextStep">
          <DropdownMenuItem as-child>
            <RouterLink
              class="menu-item menu-next"
              to="/me/verification"
            >
              <ShieldCheck aria-hidden="true" />{{ t(nextStep) }}
            </RouterLink>
          </DropdownMenuItem>
          <DropdownMenuSeparator class="menu-sep" />
        </template>
        <DropdownMenuItem as-child>
          <RouterLink
            class="menu-item"
            :to="'/me/account'"
          >
            <Settings aria-hidden="true" />{{ t('account.menu.settings') }}
          </RouterLink>
        </DropdownMenuItem>
        <template v-if="narrow">
          <DropdownMenuSeparator class="menu-sep" />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger class="menu-item">
              <Monitor aria-hidden="true" />{{ t('account.menu.appearance') }}
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent
                class="menu"
                :side-offset="4"
              >
                <DropdownMenuRadioGroup
                  :model-value="themeChoice"
                  @update:model-value="chooseTheme"
                >
                  <DropdownMenuRadioItem
                    v-for="item in themes"
                    :key="item.value"
                    class="menu-item menu-radio"
                    :value="item.value"
                  >
                    {{ t(item.label) }}<Check
                      v-if="themeChoice === item.value"
                      class="menu-check"
                      aria-hidden="true"
                    />
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger class="menu-item">
              <Globe aria-hidden="true" />{{ t('language.label') }}
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent
                class="menu"
                :side-offset="4"
              >
                <DropdownMenuRadioGroup
                  :model-value="locale"
                  @update:model-value="chooseLocale"
                >
                  <DropdownMenuRadioItem
                    v-for="option in localeOptions"
                    :key="option.value"
                    class="menu-item menu-radio"
                    :value="option.value"
                    :lang="option.value"
                  >
                    {{ option.label }}<Check
                      v-if="locale === option.value"
                      class="menu-check"
                      aria-hidden="true"
                    />
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
        </template>
        <DropdownMenuSeparator class="menu-sep" />
        <DropdownMenuItem
          class="menu-item"
          @select="signOut"
        >
          <LogOut aria-hidden="true" />{{ t('account.menu.signOut') }}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
  <RouterLink
    v-else-if="session.state.value === 'consent'"
    class="btn btn-sm btn-primary"
    :to="{ path: '/consent', query: { next: route.fullPath } }"
  >
    {{ t('consent.menu') }}
  </RouterLink>
  <button
    v-else-if="session.state.value === 'guest'"
    class="btn btn-sm btn-primary"
    type="button"
    @click="session.signIn"
  >
    {{ t('account.signIn') }}
  </button>
  <button
    v-else-if="session.state.value === 'error'"
    class="btn btn-sm account-error"
    type="button"
    :aria-label="t('account.reload')"
    :title="t('account.unavailable')"
    @click="session.reload"
  >
    <CircleAlert aria-hidden="true" />
    <span class="account-error-text">{{ t('account.reloadShort') }}</span>
  </button>
</template>

<style scoped>
.avatar { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 50%; background: linear-gradient(145deg, #6f8dff, #2d5bff); color: #fff; font: inherit; font-size: .875rem; font-weight: 600; cursor: pointer; transition: transform .3s var(--spring); }
.avatar:active { transform: scale(.92); }
.avatar-busy { cursor: progress; }
.avatar-busy svg { width: 18px; height: 18px; animation: spin .7s linear infinite; }
@media (prefers-reduced-motion: reduce) { .avatar-busy svg { animation: none; } }
.account-error svg { color: var(--warning); }
@media (max-width: 480px) { .account-error-text { display: none; } }
</style>
<style>
/* The menu is teleported out of this component, so these rules cannot be scoped. */
.menu-item.menu-head { display: grid; gap: 1px; justify-items: start; }
.menu-head .menu-name { font-weight: 600; }
.menu-head small { color: var(--label-3); font-size: .75rem; }
.menu-head[data-highlighted] small, .menu-head:hover small { color: inherit; }
.menu-item.menu-next { color: var(--accent); font-weight: 550; }
.menu-item.menu-next[data-highlighted], .menu-item.menu-next:hover { color: var(--accent); }
.menu-item.menu-next svg, .menu-item.menu-next:hover svg { color: var(--accent); }
.menu-item.menu-radio { justify-content: space-between; }
.menu-item .menu-check { color: var(--accent); }
</style>
