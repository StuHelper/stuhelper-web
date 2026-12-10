<script setup lang="ts">
import { ShieldCheck } from 'lucide-vue-next'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { scopedKey, staleTimes } from '@stuhelper/sdk/query-keys'
import { useFormat } from '../../app/i18n'
import { ApiError } from '../../shared/api/errors'
import { useScopedMutation, useScopedQuery } from '../../shared/composables/async'
import { useErrorText } from '../../shared/ui/messages'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import { readAuthorization, validConsentTarget, scopes, usePlatformApi, type Consent, type Scope } from './api'

// OAuth authorization page. The server binds the request to the signed-in person,
// the application revision, the exact redirect address, the state and the PKCE
// challenge; this page shows who is asking for what and records an explicit
// per-scope decision. Nothing is preselected.
const { t } = useI18n()
const format = useFormat()
const errorText = useErrorText()
const route = useRoute()
const api = usePlatformApi()
const request = readAuthorization(route.query)

const attempt = ref(0)
const attemptKey = ref(crypto.randomUUID())

const consentQuery = useScopedQuery<Consent>(
  (scope) => scopedKey(scope, 'open-platform', 'consent', {
    client_id: request?.client_id,
    redirect_uri: request?.redirect_uri,
    state: request?.state,
    attempt: attempt.value,
  }),
  () => api.startConsent(request!, attemptKey.value),
  {
    enabled: () => Boolean(request),
    staleTime: staleTimes.sensitive,
    gcTime: 0,
  },
)

const consent = computed(() => consentQuery.data.value)
const startBusy = computed(() => consentQuery.status.value === 'loading')
const startError = computed(() => consentQuery.error.value)
const startUncertain = computed(() => {
  const err = consentQuery.query.error.value
  return consentQuery.status.value === 'error' && err instanceof ApiError && err.uncertain
})

function start() {
  if (!request) return
  chosen.value = []
  deciding.dismiss()
  attemptKey.value = crypto.randomUUID()
  attempt.value += 1
}

function retryStart() {
  if (!request) return
  void consentQuery.reload()
}

const requested = computed(() => scopes.filter((scope) => consent.value?.requested_scopes.includes(scope)))
const chosen = ref<Scope[]>([])
const activeScopes = computed(() => consent.value?.active_granted_scopes ?? [])
const finalScopes = computed(() => scopes.filter(scope => activeScopes.value.includes(scope) || chosen.value.includes(scope)))
const scopeText = (values: Scope[]) => format.value.list(values.map(scope => t(`platform.scopes.${scope}.title`)))
function grantDuration(seconds: number) {
  const parts: string[] = []
  for (const [unit, scale] of [['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]] as const) {
    const whole = Math.floor(seconds / scale)
    if (whole) parts.push(format.value.number(whole, { style: 'unit', unit, unitDisplay: 'long' }))
    seconds %= scale
  }
  return format.value.list(parts)
}
const host = computed(() => {
  try {
    return new URL(consent.value?.redirect_uri ?? '').host
  } catch {
    return ''
  }
})
const deciding = useScopedMutation()
const needsRefresh = computed(() => deciding.error.value === 'conflict' && !deciding.uncertain.value)
const leaving = ref(false)
async function decide(decision: 'approve' | 'deny') {
  const current = consent.value
  if (!current || locked.value || (decision === 'approve' && !chosen.value.length)) return
  const body = { decision, scopes: decision === 'approve' ? scopes.filter((scope) => chosen.value.includes(scope)) : [] }
  const result = await deciding.run(`consent:${current.id}`, body, (value, key) => api.decide(current.id, value, key))
  if (result) leave(result.redirect_uri)
}
async function retryDecision() {
  const result = await deciding.retry()
  if (result) leave((result as { redirect_uri: string }).redirect_uri)
}
// The server returns the application's registered address with the code or the denial.
const invalidCallback = ref(false)
function leave(target: string) {
  if (!request || consent.value?.redirect_uri !== request.redirect_uri || !validConsentTarget(target, request.redirect_uri)) {
    invalidCallback.value = true
    return
  }
  leaving.value = true
  window.location.assign(target)
}
const locked = computed(() => deciding.busy.value || deciding.uncertain.value || needsRefresh.value || leaving.value || invalidCallback.value)
</script>

<template>
  <div class="consent">
    <section
      v-if="!request"
      class="card stack"
      role="alert"
    >
      <h1>{{ t('platform.consent.invalidTitle') }}</h1>
      <p class="muted">
        {{ t('platform.consent.invalid') }}
      </p>
    </section>
    <section
      v-else-if="!consent"
      class="card stack"
    >
      <h1>{{ t('platform.consent.title') }}</h1>
      <p
        v-if="startBusy"
        class="muted"
        role="status"
      >
        {{ t('platform.consent.loading') }}
      </p>
      <p
        v-else-if="startError && !startUncertain"
        class="notice notice-warning"
        role="alert"
      >
        {{ errorText(startError) }}
      </p>
      <button
        v-if="startError && !startUncertain"
        class="btn btn-sm"
        type="button"
        @click="start"
      >
        {{ t('common.retry') }}
      </button>
      <MutationNotice
        v-if="startUncertain"
        :busy="startBusy"
        :error="startError"
        :uncertain="startUncertain"
        @retry="retryStart"
      />
    </section>
    <form
      v-else
      class="card stack-lg"
      novalidate
      @submit.prevent="decide('approve')"
    >
      <header class="stack-sm">
        <span
          class="badge"
          aria-hidden="true"
        ><ShieldCheck /></span>
        <h1>{{ t('platform.consent.heading', { name: consent.application.name }) }}</h1>
        <p class="muted">
          {{ consent.application.purpose }}
        </p>
        <p class="subtle small">
          {{ t('platform.consent.client', { id: consent.application.id, host }) }}
        </p>
      </header>
      <section
        v-if="activeScopes.length"
        class="stack-xs"
        aria-labelledby="consent-current-scopes"
      >
        <h2
          id="consent-current-scopes"
          class="field-label"
        >
          {{ t('platform.consent.currentScopes') }}
        </h2>
        <p>{{ scopeText(activeScopes) }}</p>
        <p
          v-if="consent.active_grant_expires_at"
          class="small muted"
        >
          {{ t('platform.consent.currentExpiry', { time: format.dateTime(consent.active_grant_expires_at) }) }}
        </p>
      </section>
      <fieldset
        class="stack-sm"
        :disabled="locked"
      >
        <legend class="field-label">
          {{ t('platform.consent.choose') }}
        </legend>
        <label
          v-for="scope in requested"
          :key="scope"
          class="check"
        >
          <input
            v-model="chosen"
            type="checkbox"
            :value="scope"
          >
          <span class="stack-xs">
            <span>{{ t(`platform.scopes.${scope}.title`) }}</span>
            <span class="subtle">{{ t(`platform.scopes.${scope}.detail`) }}</span>
          </span>
        </label>
      </fieldset>
      <section
        v-if="chosen.length"
        class="stack-xs"
        aria-labelledby="consent-final-scopes"
      >
        <h2
          id="consent-final-scopes"
          class="field-label"
        >
          {{ t('platform.consent.finalScopes') }}
        </h2>
        <p>{{ scopeText(finalScopes) }}</p>
        <p class="small muted">
          {{ t('platform.consent.renewal', { duration: grantDuration(consent.application.grant_seconds) }) }}
        </p>
      </section>
      <ul class="stack-sm small muted terms">
        <li>{{ t('platform.consent.limits') }}</li>
        <li>{{ t('platform.consent.withdraw') }}</li>
        <li>{{ t('platform.consent.expires', { time: format.dateTime(consent.expires_at) }) }}</li>
      </ul>
      <div
        v-if="needsRefresh"
        class="notice notice-warning"
        role="alert"
      >
        <span>{{ t('platform.consent.restartRequired') }}</span>
        <button
          class="btn btn-sm"
          type="button"
          @click="start"
        >
          {{ t('platform.consent.restart') }}
        </button>
      </div>
      <MutationNotice
        v-else
        :busy="deciding.busy.value"
        :error="deciding.error.value"
        :uncertain="deciding.uncertain.value"
        @retry="retryDecision"
      />
      <p
        v-if="invalidCallback"
        role="alert"
        class="notice notice-error"
      >
        {{ errorText('incompatible') }}
      </p>
      <div class="form-actions">
        <button
          class="btn btn-primary"
          type="submit"
          :disabled="!chosen.length || locked"
        >
          {{ t('platform.consent.approve', { count: format.number(chosen.length ? finalScopes.length : 0) }) }}
        </button>
        <button
          class="btn"
          type="button"
          :disabled="locked"
          @click="decide('deny')"
        >
          {{ t('platform.consent.deny') }}
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.consent { max-width: 34rem; margin: clamp(1rem, 6vh, 4rem) auto; }
.consent h1 { font-size: clamp(1.25rem, 1.1rem + .8vw, 1.625rem); line-height: 1.3; }
.badge { display: grid; place-items: center; width: 48px; height: 48px; border-radius: 14px; background: var(--c-green); color: #fff; }
.badge svg { width: 26px; height: 26px; }
.check { display: flex; align-items: flex-start; gap: .5rem; }
.check input { margin-block-start: .25rem; }
.stack-xs { display: grid; gap: .125rem; }
.terms { padding-inline-start: 1.25rem; list-style: disc; }
</style>
