<script setup lang="ts">
import { ref, toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { toast } from '../../shared/ui/toast'
import ConfirmDialog from '../../shared/ui/ConfirmDialog.vue'
import type { useVerificationFlow } from './flow'
import type { useMarketConsent } from './market-consent'
import ActionError from './ActionError.vue'
import CheckGate from './CheckGate.vue'
import SchoolPicker from './SchoolPicker.vue'

const props = defineProps<{
  flow: ReturnType<typeof useVerificationFlow>
  market: ReturnType<typeof useMarketConsent>
  external: boolean
  needsMarket: boolean
  showIdentityForm: boolean
  methodDescription: string
  shownError: string
  cooldownSeconds: number
}>()
const outsideRoster = defineModel<boolean>('outsideRoster', { required: true })
const rosterMissing = defineModel<boolean>('rosterMissing', { required: true })
const { t } = useI18n()
const format = useFormat()
const { flow, market } = props
const { form } = flow
const external = toRef(props, 'external')
const needsMarket = toRef(props, 'needsMarket')
const confirmMarketWithdrawal = ref(false)
async function submitIdentity() {
  const choice = needsMarket.value ? market.choice() : undefined
  if (needsMarket.value && !choice) return
  await flow.submitIdentity(external.value, choice)
  if (['real_name_no_record', 'market_consent_required', 'market_consent_changed'].includes(flow.error.value)) {
    rosterMissing.value = !external.value
    await market.refresh()
  } else if (choice && (flow.notice.value === 'identityDone' || flow.error.value.startsWith('market_'))) {
    await market.refresh()
  }
}
async function withdrawMarket() {
  if (await market.withdraw()) {
    confirmMarketWithdrawal.value = false
    toast(t('verification.marketWithdrawn'))
  }
}
</script>

<template>
  <section
    v-if="showIdentityForm"
    class="card stack"
  >
    <h2>{{ t('verification.start') }}</h2>
    <label class="check">
      <input
        v-model="outsideRoster"
        type="checkbox"
        :disabled="flow.busy.value"
      >
      <span>{{ t('verification.outsideRoster') }}</span>
    </label>
    <p
      v-if="!outsideRoster && !flow.loading.value && !flow.schools.value.length"
      class="empty"
    >
      {{ t('verification.noSchools') }}
    </p>
    <form
      v-else
      class="stack verification-form"
      @submit.prevent="submitIdentity"
    >
      <SchoolPicker
        v-if="!outsideRoster"
        :model-value="flow.selectedSchool.value"
        :schools="flow.schools.value"
        :disabled="flow.busy.value"
        @select="flow.selectSchool"
      />
      <p
        v-if="!external && !flow.availableMethods.value.includes('real_name_identity_check')"
        class="notice notice-warning small"
      >
        {{ t('errors.method_unavailable') }}
      </p>
      <p
        v-if="methodDescription && !external"
        class="small muted"
      >
        {{ t(methodDescription) }}
      </p>
      <p class="small muted">
        {{ t('verification.privacy') }}
      </p>
      <label
        v-if="!external"
        class="check"
      >
        <input
          v-model="flow.consent.value"
          type="checkbox"
          :disabled="flow.busy.value"
          required
        >
        <span>{{ t('verification.consent') }}</span>
      </label>
      <div class="form-grid">
        <label
          v-if="!external"
          class="field"
        >
          <span class="field-label">{{ t('verification.studentId') }}</span>
          <input
            v-model.trim="form.student_id"
            class="input"
            autocomplete="off"
            maxlength="64"
            required
            :disabled="flow.busy.value"
          >
        </label>
        <label class="field">
          <span class="field-label">{{ t('verification.name') }}</span>
          <input
            v-model.trim="form.name"
            class="input"
            autocomplete="name"
            maxlength="100"
            required
            :disabled="flow.busy.value"
          >
        </label>
        <label class="field">
          <span class="field-label">{{ t('verification.document') }}</span>
          <input
            v-model.trim="form.document_number"
            class="input"
            autocomplete="off"
            maxlength="32"
            required
            :disabled="flow.busy.value"
          >
        </label>
      </div>
      <div
        v-if="needsMarket"
        class="stack-sm"
        aria-live="polite"
      >
        <p v-if="market.notice.status.value === 'loading'">
          {{ t('common.loading') }}
        </p>
        <template v-else-if="market.notice.status.value === 'error'">
          <ActionError :code="market.notice.error.value" />
          <button
            class="btn"
            type="button"
            @click="market.refresh"
          >
            {{ t('common.retry') }}
          </button>
        </template>
        <template v-else-if="market.notice.data.value?.available">
          <p
            class="market-notice"
            :lang="market.notice.data.value.locale"
          >
            {{ market.notice.data.value.text }}
          </p>
          <label class="check">
            <input
              v-model="market.accepted.value"
              type="checkbox"
              required
              :disabled="flow.busy.value || market.withdrawing.value"
            >
            <span>{{ t('verification.agreeMarket') }}</span>
          </label>
        </template>
        <p v-else-if="market.notice.status.value === 'ready'">
          {{ t('errors.online_identity_unsupported') }}
        </p>
      </div>
      <CheckGate
        :checking="flow.checking.value"
        :remaining="cooldownSeconds"
      />
      <ActionError :code="flow.errorTarget.value === 'form' ? (rosterMissing && shownError === 'market_consent_required' ? 'real_name_no_record' : shownError) : ''">
        <span v-if="flow.marketRetryAt.value"> {{ t('verification.marketRetryAt', { time: format.dateTime(flow.marketRetryAt.value) }) }}</span>
      </ActionError>
      <div class="form-actions">
        <button
          class="btn btn-primary"
          type="submit"
          :disabled="flow.busy.value || flow.checkUncertain.value || cooldownSeconds > 0 || (!external && (!flow.consent.value || !flow.availableMethods.value.includes('real_name_identity_check'))) || (needsMarket && !market.choice())"
          :aria-busy="flow.busy.value || undefined"
        >
          {{ t('verification.submit') }}
        </button>
      </div>
    </form>
  </section>
  <section
    v-if="market.notice.data.value?.state.active"
    class="card stack-sm"
  >
    <p
      v-if="market.notice.data.value.state.consented_at"
      class="muted small"
    >
      {{ t('verification.marketAccepted', { version: market.notice.data.value.version, time: format.dateTime(market.notice.data.value.state.consented_at) }) }}
    </p>
    <button
      type="button"
      class="btn btn-sm"
      :disabled="market.withdrawing.value || flow.busy.value"
      @click="confirmMarketWithdrawal = true"
    >
      {{ t('verification.withdrawMarket') }}
    </button>
    <ConfirmDialog
      :open="confirmMarketWithdrawal"
      :title="t('verification.withdrawMarket')"
      :message="t('verification.marketWithdrawConfirm')"
      :confirm-label="t('verification.withdrawMarket')"
      :busy="market.withdrawing.value"
      :error="market.withdrawalError.value"
      @confirm="withdrawMarket"
      @retry="withdrawMarket"
      @cancel="confirmMarketWithdrawal = false"
    />
  </section>
  <div
    v-if="flow.summary.value?.identity_verified && market.notice.status.value === 'error'"
    class="stack-sm"
  >
    <ActionError :code="market.notice.error.value" />
    <button
      type="button"
      class="btn"
      @click="market.refresh"
    >
      {{ t('common.retry') }}
    </button>
  </div>
</template>

<style scoped>
.market-notice { white-space: pre-line; overflow-wrap: anywhere; }
</style>
