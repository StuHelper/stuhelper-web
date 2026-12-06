<script setup lang="ts">
import { CircleCheck, CircleX } from 'lucide-vue-next'
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useLeaveGuard } from '../../shared/composables/leave'
import { useMutation } from '../../shared/composables/async'
import { ApiError, errorCode } from '../../shared/api/errors'
import { useSession, type Profile } from '../../shared/session'
import { useErrorText } from '../../shared/ui/messages'
import MeLayout from '../account/MeLayout.vue'
import ProfileSubmissionNotice from '../account/ProfileSubmissionNotice.vue'
import { qqErrorCode, useQqBindingApi, type QqProfileOffer, type QqStatus } from './api'
import QqConflictReference from './QqConflictReference.vue'
import QqProfileOfferDialog from './QqProfileOffer.vue'

// QQ Connect returns here with `state` and `code`, or with `state` and an error when the
// user declined. The page confirms or cancels once, then removes the parameters from the
// address so a reload or a shared link cannot reuse them.
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const api = useQqBindingApi()
const session = useSession()
const errorText = useErrorText()
const phase = ref<'working' | 'bound' | 'declined' | 'failed'>('working')
const failure = ref('')
const conflictReference = ref<string>()
const result = ref<QqStatus>()
const profileOffer = ref<QqProfileOffer>()
const adoption = useMutation()
const preparingAdoption = ref(false)
const adoptionError = ref('')
const offerUnavailable = ref(false)
const appliedNickname = ref<Profile['nickname_submission_state'] | 'applied'>()
const appliedAvatar = ref<Profile['avatar_submission_state'] | 'applied'>()
let requested = { nickname: false, avatar: false }

// QQ sends exactly one state and either one code or one error. Anything else (missing,
// repeated or both) is an invalid callback and is never sent to the server.
const one = (value: unknown) => (typeof value === 'string' ? value : '')
const repeated = (value: unknown) => Array.isArray(value)
const query = route.query
const malformed = repeated(query.state) || repeated(query.code) || repeated(query.error) || !one(query.state) || (!one(query.code) === !one(query.error))

const lifetime = new AbortController()
onBeforeUnmount(() => lifetime.abort())
const key = crypto.randomUUID()
const state = one(query.state)
const code = one(query.code)
const providerError = one(query.error)
const retryable = ref(false)
useLeaveGuard(() => phase.value === 'working' || retryable.value || preparingAdoption.value || adoption.busy.value || adoption.uncertain.value ? t('common.leaveUncertain') : '')

// What QQ's own error means once the attempt has been closed on the server.
function qqOutcome(error: string): { phase: 'declined' | 'failed'; failure: string } {
  if (error === 'access_denied') return { phase: 'declined', failure: '' }
  if (error === '100010' || error === 'redirect_uri_mismatch') return { phase: 'failed', failure: 'redirect_uri_mismatch' }
  if (error === '100048') return { phase: 'failed', failure: 'unionid_permission_required' }
  return { phase: 'failed', failure: 'reauthorization_required' }
}
async function confirm() {
  retryable.value = false
  phase.value = 'working'
  if (malformed) {
    phase.value = 'failed'
    failure.value = 'invalid_state'
    return
  }
  try {
    if (code) {
      const { profile_offer, ...status } = await api.confirmConnect({ state, code }, key, undefined, lifetime.signal)
      result.value = status
      phase.value = 'bound'
      if (status.connect.bound && profile_offer && (profile_offer.nickname || profile_offer.avatar_available)) profileOffer.value = profile_offer
    } else {
      // Declining or failing at QQ still ends this attempt so the state cannot be used later.
      result.value = await api.cancelConnect({ state }, key, lifetime.signal)
      const outcome = qqOutcome(providerError)
      phase.value = outcome.phase
      failure.value = outcome.failure
    }
  } catch (error) {
    phase.value = 'failed'
    const code = qqErrorCode(errorCode(error))
    retryable.value = !lifetime.signal.aborted && ['network', 'timeout', 'processing', 'unavailable'].includes(code)
    failure.value = code
    conflictReference.value = code === 'ownership_conflict' && error instanceof ApiError ? error.details?.conflictRef : undefined
  }
}

function settleAdoption(saved: Profile | undefined) {
  if (!saved) {
    const failure = adoption.error.value
    offerUnavailable.value = ['not_found', 'qq_profile_offer_not_found'].includes(failure)
    adoptionError.value = failure === 'conflict' ? t('profile.conflict')
      : offerUnavailable.value ? t('qq.profileAdoption.expired')
        : errorText(failure)
    return
  }
  if (requested.nickname) appliedNickname.value = saved.nickname_submission_state ?? 'applied'
  if (requested.avatar) appliedAvatar.value = saved.avatar_submission_state ?? 'applied'
  profileOffer.value = undefined
}
async function applyProfileOffer(nickname: boolean, avatar: boolean) {
  const offer = profileOffer.value
  if (!offer || preparingAdoption.value || adoption.busy.value || adoption.uncertain.value) return
  preparingAdoption.value = true
  adoptionError.value = ''
  try {
    if (session.state.value !== 'member') await session.reload()
    const current = await session.currentProfile(lifetime.signal)
    requested = { nickname, avatar }
    const selection = { offer_token: offer.token, use_nickname: nickname, use_avatar: avatar, revision: current.revision }
    settleAdoption(await adoption.run('qq-profile-adoption', selection, session.adoptQqProfile))
  } catch (failure) {
    adoptionError.value = errorText(errorCode(failure))
  } finally { preparingAdoption.value = false }
}
async function retryAdoption() {
  settleAdoption(await adoption.retry() as Profile | undefined)
}
onMounted(() => {
  // The code and state leave the address at once, so reloading or sharing cannot reuse them.
  void router.replace({ path: route.path, query: {} })
  void confirm()
})

const known = ['invalid_state', 'invalid_input', 'reauthorization_required', 'processing', 'unionid_missing', 'unionid_permission_required', 'redirect_uri_mismatch', 'already_bound', 'ownership_conflict', 'casdoor_conflict', 'revision_conflict', 'rate_limited', 'account_closed', 'forbidden', 'unauthenticated', 'connect_disabled', 'connect_unconfigured', 'unavailable']
// Bound here, but the QQ sign-in is not linked to the same QQ yet: the account page explains.
const loginPending = computed(() => phase.value === 'bound' && result.value?.connect_login !== undefined && result.value.connect_login !== 'linked')
</script>

<template>
  <MeLayout
    :title="t('qq.callback.title')"
    back="/me/account"
    :back-label="t('qq.callback.back')"
    :require-sign-in="false"
  >
    <div
      class="card stack center"
      role="status"
      aria-live="polite"
    >
      <template v-if="phase === 'working'">
        <p class="muted">
          {{ t('qq.callback.working') }}
        </p>
      </template>
      <template v-else-if="phase === 'bound'">
        <CircleCheck
          class="icon success"
          aria-hidden="true"
        />
        <p>{{ t('qq.callback.bound') }}</p>
        <p class="muted small">
          {{ result?.complete ? t('qq.complete') : t('qq.requirement') }}
        </p>
        <p
          v-if="loginPending"
          class="muted small"
        >
          {{ t('qq.callback.loginPending') }}
        </p>
      </template>
      <template v-else-if="phase === 'declined'">
        <CircleX
          class="icon"
          aria-hidden="true"
        />
        <p>{{ t('qq.callback.declined') }}</p>
      </template>
      <template v-else>
        <CircleX
          class="icon danger"
          aria-hidden="true"
        />
        <p>{{ t(known.includes(failure) ? `qq.errors.${failure}` : 'qq.errors.unavailable') }}</p>
        <QqConflictReference :reference="conflictReference" />
      </template>
      <button
        v-if="retryable"
        class="btn"
        type="button"
        @click="confirm"
      >
        {{ t('common.retryOriginal') }}
      </button>
      <RouterLink
        v-if="phase !== 'working'"
        class="btn btn-primary"
        to="/me/account"
      >
        {{ t('qq.callback.back') }}
      </RouterLink>
    </div>
    <ProfileSubmissionNotice
      :nickname="appliedNickname"
      :avatar="appliedAvatar"
    />
    <RouterLink
      v-if="appliedNickname || appliedAvatar"
      class="btn"
      to="/me/profile"
    >
      {{ t('profile.title') }}
    </RouterLink>
    <QqProfileOfferDialog
      v-if="profileOffer"
      :open="true"
      :offer="profileOffer"
      :busy="preparingAdoption || adoption.busy.value"
      :retryable="adoption.uncertain.value"
      :error="adoptionError"
      :unavailable="offerUnavailable"
      @close="profileOffer = undefined"
      @apply="applyProfileOffer"
      @retry="retryAdoption"
    />
  </MeLayout>
</template>

<style scoped>
.center { justify-items: center; text-align: center; }
.icon { width: 2.5rem; height: 2.5rem; color: var(--label-3); }
.success { color: var(--success); }
.danger { color: var(--danger); }
</style>
