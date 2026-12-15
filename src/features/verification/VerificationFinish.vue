<script setup lang="ts">
import { Copy } from 'lucide-vue-next'
import { isolate } from '../../shared/format'
import { toast } from '../../shared/ui/toast'
import EmailCodeStep from './EmailCodeStep.vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import type { useVerificationFlow } from './flow'
import ActionError from './ActionError.vue'
import CheckGate from './CheckGate.vue'

const props = defineProps<{
  flow: ReturnType<typeof useVerificationFlow>
  label: (prefix: string, code: string, fallback?: string) => string
  shownError: string
  cooldownSeconds: number
  codeStep: boolean
}>()
const { flow } = props
const { form } = flow
const { t } = useI18n()
const format = useFormat()
const emit = defineEmits<{ close: [] }>()
async function copyInbound(address: string) {
  try {
    await navigator.clipboard.writeText(address)
    toast(t('verification.inboundAddressCopied'))
  } catch {
    toast(t('verification.inboundCopyFailed'))
  }
}
</script>

<template>
  <div
    class="stack step-body"
  >
    <CheckGate
      v-if="codeStep && flow.checking.value"
      :checking="flow.checking.value"
      :remaining="cooldownSeconds"
    />
    <EmailCodeStep
      v-if="codeStep && flow.email.value"
      v-model:code="form.code"
      :challenge="flow.email.value"
      :sent-at="flow.emailSentAt.value"
      :retry-resend="flow.transferRetry.value"
      :busy="flow.busy.value"
      :error="flow.errorTarget.value === 'email' || flow.errorTarget.value === 'form' ? shownError : ''"
      @confirm="flow.confirmEmail"
      @resend="flow.resendEmail"
      @back="flow.backToMethod"
    />
    <section
      v-if="flow.active.value?.school_challenge"
      class="notice notice-info stack"
      aria-live="polite"
    >
      <div class="stack-sm">
        <h3>{{ t('verification.schoolProgress') }}</h3>
        <p>{{ label('verification.schoolStates', flow.active.value.school_challenge.state) }}</p>
        <p v-if="flow.active.value.school_challenge.code">
          {{ label('verification.schoolErrors', flow.active.value.school_challenge.code) }}
        </p>
        <p class="subtle">
          {{ t('verification.expiresAt', { time: format.dateTime(flow.active.value.school_challenge.expires_at) }) }}
        </p>
      </div>
      <ActionError :code="flow.errorTarget.value === 'school' ? flow.error.value : ''" />
      <form
        v-if="flow.active.value.school_challenge.state === 'waiting_sms'"
        class="stack-sm"
        @submit.prevent="flow.continueSchool('submit_sms')"
      >
        <p class="small">
          {{ t('verification.schoolSmsHelp', { phone: isolate(flow.active.value.school_challenge.masked_phone) }) }}
        </p>
        <div class="row">
          <label class="field">
            <span class="field-label">{{ t('verification.schoolSms') }}</span>
            <input
              v-model="flow.smsCode.value"
              class="input"
              inputmode="numeric"
              autocomplete="one-time-code"
              pattern="[0-9]{4,8}"
              maxlength="8"
              required
              :disabled="flow.busy.value"
            >
          </label>
          <button
            class="btn btn-primary"
            :disabled="flow.busy.value"
          >
            {{ t('common.confirm') }}
          </button>
        </div>
      </form>
      <button
        v-if="flow.schoolPending.value"
        class="btn btn-sm"
        type="button"
        :disabled="flow.busy.value"
        @click="flow.continueSchool('cancel')"
      >
        {{ t('verification.cancelSchool') }}
      </button>
    </section>
    <template v-if="flow.active.value && !codeStep">
      <div
        class="notice"
        role="status"
      >
        <span>{{ t('verification.applicationState', { state: label('verification.states', flow.active.value.state) }) }}</span>
        <span
          v-if="flow.active.value.review_note"
          class="small"
        >{{ flow.active.value.review_note }}</span>
        <span
          v-if="flow.active.value.qualification_expires_at"
          class="subtle"
        >{{ t('verification.expiresAt', { time: format.dateTime(flow.active.value.qualification_expires_at) }) }}</span>
      </div>
      <CheckGate
        :checking="flow.checking.value"
        :remaining="cooldownSeconds"
      />
      <ActionError :code="flow.errorTarget.value === 'form' ? shownError : ''" />
      <div class="form-actions">
        <button
          class="btn"
          type="button"
          :disabled="flow.busy.value"
          @click="flow.refreshApplication"
        >
          {{ t('verification.refreshStatus') }}
        </button>
        <button
          v-if="!flow.schoolPending.value"
          class="btn btn-ghost"
          type="button"
          :disabled="flow.busy.value"
          @click="emit('close')"
        >
          {{ t('common.close') }}
        </button>
      </div>
    </template>
    <section
      v-if="flow.email.value && flow.writable.value && flow.selectedMethod.value === 'student_email_inbound_challenge'"
      class="notice notice-info stack"
    >
      <p><bdi dir="ltr">{{ flow.email.value.masked_email }}</bdi> · {{ label('verification.states', flow.email.value.state) }}</p>
      <p class="subtle">
        {{ t('verification.expiresAt', { time: format.dateTime(flow.email.value.expires_at) }) }}
      </p>
      <p class="small">
        {{ t('verification.inboundHelp') }}
      </p>
      <div class="row">
        <code class="mono">{{ flow.email.value.target_address }}</code>
        <button
          class="btn btn-sm"
          type="button"
          @click="copyInbound(flow.email.value.target_address)"
        >
          <Copy aria-hidden="true" />{{ t('verification.copyInboundAddress') }}
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
@media (max-width: 640px) {
  .form-actions .btn { flex: 1 1 auto; }
}
</style>
