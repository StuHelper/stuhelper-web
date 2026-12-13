<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { errorCode } from '../../shared/api/errors'
import { useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import { useSession } from '../../shared/session'
import AsyncState from '../../shared/ui/AsyncState.vue'
import ConfirmDialog from '../../shared/ui/ConfirmDialog.vue'

const { t } = useI18n()
const format = useFormat()
const session = useSession()
const devices = useScopedQuery(
  scope => [...queryKeys.scopePrefix(scope), 'account', 'sessions'],
  signal => session.activeSessions(signal),
  { staleTime: staleTimes.sensitive, gcTime: 0 },
)
const items = computed(() => [...(devices.data.value?.items ?? [])].sort((a, b) =>
  Number(b.current) - Number(a.current) || Date.parse(b.confirmed_at) - Date.parse(a.confirmed_at)))
const times = ['created_at', 'confirmed_at', 'expires_at'] as const

// The dialog keeps showing the chosen scope while it closes, so its text does not
// switch to the other scope during the closing animation.
const signOutScope = ref<'device' | 'all'>('device')
const signOutOpen = ref(false)
function askSignOut(scope: 'device' | 'all') {
  signOutScope.value = scope
  signOutError.value = ''
  signOutOpen.value = true
}
const signOutError = ref('')
const signOutBusy = ref(false)
async function signOut() {
  if (!signOutOpen.value || signOutBusy.value) return
  signOutBusy.value = true
  signOutError.value = ''
  try {
    await session.signOut(signOutScope.value === 'all')
  } catch (failure) {
    signOutError.value = errorCode(failure)
  } finally {
    signOutBusy.value = false
  }
}
</script>

<template>
  <section
    class="section"
    aria-labelledby="security-devices"
  >
    <div class="row-between">
      <h2
        id="security-devices"
        class="d-title"
      >
        {{ t('security.devices') }}
      </h2>
      <button
        class="btn btn-sm"
        type="button"
        :disabled="devices.status.value === 'loading'"
        @click="devices.reload()"
      >
        {{ t('common.refresh') }}
      </button>
    </div>
    <AsyncState
      :status="devices.status.value"
      :error="devices.error.value"
      :empty="items.length === 0"
      @retry="devices.reload"
    >
      <ul class="group">
        <li
          v-for="(item, index) in items"
          :key="item.id"
          class="group-row"
        >
          <div class="group-body">
            <span class="group-title">
              {{ item.current ? t('security.currentDevice') : t('security.otherSession', { number: items[0]?.current ? index : index + 1 }) }}
            </span>
            <dl class="session-times group-detail">
              <div
                v-for="field in times"
                :key="field"
              >
                <dt>{{ t(`security.times.${field}`) }}</dt>
                <dd><time :datetime="item[field]">{{ format.dateTime(item[field]) }}</time></dd>
              </div>
            </dl>
          </div>
        </li>
      </ul>
    </AsyncState>
    <p class="subtle">
      {{ t('me.sessions.hint') }}
    </p>
    <div class="group">
      <button
        v-for="scope in (['device', 'all'] as const)"
        :key="scope"
        type="button"
        class="group-row sign-out"
        :class="{ danger: scope === 'all' }"
        :disabled="signOutBusy"
        @click="askSignOut(scope)"
      >
        {{ t(scope === 'all' ? 'account.signOutAll' : 'account.signOut') }}
      </button>
    </div>
    <ConfirmDialog
      :open="signOutOpen"
      :title="t(signOutScope === 'all' ? 'account.signOutAll' : 'account.signOut')"
      :confirm-label="t(signOutScope === 'all' ? 'account.signOutAll' : 'account.signOut')"
      :message="t(signOutScope === 'all' ? 'me.sessions.allConfirm' : 'me.sessions.deviceConfirm')"
      :danger="signOutScope === 'all'"
      :busy="signOutBusy"
      :error="signOutError"
      @confirm="signOut"
      @cancel="signOutOpen = false"
    />
  </section>
</template>

<style scoped>
.session-times { display: grid; gap: .25rem 1rem; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr)); margin: .375rem 0 0; }
.session-times > div { display: flex; flex-wrap: wrap; gap: .125rem .5rem; justify-content: space-between; }
.session-times dd { margin: 0; color: var(--label); }
button.sign-out { justify-content: center; text-align: center; color: var(--accent); font-weight: 500; }
button.sign-out.danger { color: var(--danger); }
</style>
