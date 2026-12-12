<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorCode } from '../../shared/api/errors'
import { useScopedMutation, useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import { useLeaveGuard } from '../../shared/composables/leave'
import ConfirmDialog from '../../shared/ui/ConfirmDialog.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { toast } from '../../shared/ui/toast'
import { useErrorText } from '../../shared/ui/messages'
import PayeeFields from './PayeeFields.vue'
import { minorText, parseIvory, useWalletApi, type Order } from './api'
import { refundableAmount, useWalletFormat } from './walletFormat'

const emit = defineEmits<{ refresh: []; reloadOrders: [] }>()
const { t } = useI18n()
const { ivory } = useWalletFormat()
const errorText = useErrorText()
const api = useWalletApi()

const emptyPayee = () => ({ method: '', name: '', account: '' })
const payee = ref(emptyPayee())
const includePayee = ref(false)
const payeeComplete = computed(() => Object.values(payee.value).every(value => !!value.trim()))
const payeeFor = shallowRef<Order>()
const payeeWrite = useScopedMutation({ invalidateKeys: (scope) => [queryKeys.billing.orders(scope)] })
const savedPayee = useScopedQuery(
  (scope) => [...queryKeys.scopePrefix(scope), 'billing', 'payee', payeeFor.value?.id ?? ''],
  async (signal) => {
    if (!payeeFor.value) return false
    try {
      await api.payee(payeeFor.value.id, signal)
      return true
    } catch (failure) {
      if (['billing_not_found', 'not_found'].includes(errorCode(failure))) return false
      throw failure
    }
  },
  { immediate: false, staleTime: staleTimes.sensitive },
)
function openPayee(order: Order) {
  payeeWrite.dismiss()
  payeeFor.value = order
  payee.value = emptyPayee()
  void savedPayee.reload()
}
function closePayee() {
  if (payeeWrite.busy.value || payeeWrite.uncertain.value) return
  payeeFor.value = undefined
  payee.value = emptyPayee()
  savedPayee.clear()
}
async function savePayee(retry = false) {
  const order = payeeFor.value
  if (!order || !payeeComplete.value) return
  const result = retry ? await payeeWrite.retry() : await payeeWrite.run(`payee:${order.id}`, payee.value, (body, key) => api.setPayee(order.id, body, key))
  if (result) {
    closePayee()
    emit('reloadOrders')
    toast(t('wallet.receipt.submitted'))
  }
}
const refunding = shallowRef<Order>()
const refundAmount = ref('')
const refundReason = ref('')
const refundWrite = useScopedMutation({ invalidateKeys: (scope) => [queryKeys.billing.wallet(scope), queryKeys.billing.orders(scope)] })
const refundMinor = computed(() => parseIvory(refundAmount.value))
const refundError = computed(() => {
  if (!refundAmount.value.trim()) return ''
  const value = refundMinor.value
  if (value === undefined || value <= 0) return t('wallet.refund.invalidAmount')
  const limit = refundableAmount(refunding.value)
  return value > limit ? t('wallet.refund.tooMuch', { amount: ivory(limit) }) : ''
})
watch(refunding, order => { if (!order) payee.value = emptyPayee() })
function openRefund(order: Order) {
  payee.value = emptyPayee()
  includePayee.value = false
  refunding.value = order
  refundAmount.value = minorText(refundableAmount(order))
  refundReason.value = ''
}
async function submitRefund() {
  const order = refunding.value
  const minor = refundMinor.value
  if ((includePayee.value && !payeeComplete.value) || !order || minor === undefined || refundError.value || !refundReason.value.trim()) return
  const result = await refundWrite.run(`refund:${order.id}`, { topup_id: order.id, amount_minor: minor, reason: refundReason.value.trim(), ...(includePayee.value ? { payee: payee.value } : {}) }, (body, key) => api.refund(body, key))
  if (result) refunded()
}
async function retryRefund() {
  if (await refundWrite.retry()) refunded()
}
function refunded() {
  payee.value = emptyPayee()
  refunding.value = undefined
  emit('refresh')
  toast(t('wallet.refund.submitted'))
}

const withdrawing = shallowRef<Order>()
const withdrawWrite = useScopedMutation({ invalidateKeys: (scope) => [queryKeys.billing.wallet(scope), queryKeys.billing.orders(scope)] })
async function withdrawRefund(retry = false) {
  const order = withdrawing.value
  if (!order) return
  const result = retry ? await withdrawWrite.retry() : await withdrawWrite.run(`refund-cancel:${order.id}`, undefined, (_, key) => api.cancelRefund(order.id, key))
  if (result || withdrawWrite.error.value === 'billing_conflict') {
    withdrawing.value = undefined
    emit('refresh')
    toast(t(result ? 'wallet.refund.withdrawn' : 'wallet.refund.withdrawConflict'))
  }
}

// Manual refunds ask the user for a receiving account reference after review.
const receiptFor = shallowRef<Order>()
const receipt = ref('')
const receiptWrite = useScopedMutation({ invalidateKeys: (scope) => [queryKeys.billing.orders(scope)] })
useLeaveGuard(() => [refundWrite, withdrawWrite, payeeWrite, receiptWrite].some(action => action.uncertain.value) ? t('common.leaveUncertain') : '')
async function submitReceipt() {
  const order = receiptFor.value
  if (!order || !receipt.value.trim()) return
  const result = await receiptWrite.run(`receipt:${order.id}`, { receipt_reference: receipt.value.trim() }, (body, key) => api.receipt(order.id, body, key))
  if (result) receiptDone()
}
async function retryReceipt() {
  if (await receiptWrite.retry()) receiptDone()
}
function receiptDone() {
  receiptFor.value = undefined
  receipt.value = ''
  emit('refresh')
  toast(t('wallet.receipt.submitted'))
}

function openWithdraw(order: Order) {
  withdrawWrite.dismiss()
  withdrawing.value = order
}
function openReceipt(order: Order) {
  receipt.value = ''
  receiptFor.value = order
}
defineExpose({ openPayee, openRefund, openWithdraw, openReceipt })
</script>

<template>
  <SheetDialog
    :open="!!refunding"
    :title="t('wallet.refund.title')"
    :description="t('wallet.refund.hint')"
    @close="!refundWrite.busy.value && !refundWrite.uncertain.value && (refunding = undefined)"
  >
    <form
      class="stack"
      novalidate
      @submit.prevent="submitRefund"
    >
      <div class="field">
        <label
          class="field-label"
          for="wallet-refund-amount"
        >{{ t('wallet.refund.amount') }}</label>
        <input
          id="wallet-refund-amount"
          v-model="refundAmount"
          class="input"
          inputmode="decimal"
          autocomplete="off"
          :aria-invalid="!!refundError"
          aria-describedby="wallet-refund-amount-hint"
          :disabled="refundWrite.busy.value || refundWrite.uncertain.value"
        >
        <span
          id="wallet-refund-amount-hint"
          :class="refundError ? 'field-error' : 'field-hint'"
        >{{ refundError || t('wallet.refund.limit', { amount: ivory(refundableAmount(refunding)) }) }}</span>
      </div>
      <div class="field">
        <label
          class="field-label"
          for="wallet-refund-reason"
        >{{ t('wallet.refund.reason') }}</label>
        <textarea
          id="wallet-refund-reason"
          v-model="refundReason"
          class="textarea"
          maxlength="1000"
          :disabled="refundWrite.busy.value || refundWrite.uncertain.value"
        />
      </div>
      <label class="check">
        <input
          v-model="includePayee"
          type="checkbox"
          :disabled="refundWrite.busy.value || refundWrite.uncertain.value"
        >
        {{ t('wallet.payee.title') }}
      </label>
      <PayeeFields
        v-if="includePayee"
        v-model="payee"
        :disabled="refundWrite.busy.value || refundWrite.uncertain.value"
      />
      <MutationNotice
        :busy="refundWrite.busy.value"
        :error="refundWrite.error.value"
        :uncertain="refundWrite.uncertain.value"
        @retry="retryRefund"
      />
      <div class="form-actions">
        <button
          class="btn btn-primary"
          type="submit"
          :disabled="(includePayee && !payeeComplete) || !refundMinor || !!refundError || !refundReason.trim() || refundWrite.busy.value || refundWrite.uncertain.value"
        >
          {{ t('wallet.refund.submit') }}
        </button>
        <button
          class="btn"
          type="button"
          :disabled="refundWrite.busy.value || refundWrite.uncertain.value"
          @click="refunding = undefined"
        >
          {{ t('common.cancel') }}
        </button>
      </div>
    </form>
  </SheetDialog>
  <ConfirmDialog
    :open="!!withdrawing"
    :title="t('wallet.refund.withdraw')"
    :message="t('wallet.refund.withdrawConfirm')"
    :busy="withdrawWrite.busy.value"
    :error="withdrawWrite.error.value"
    :uncertain="withdrawWrite.uncertain.value"
    @confirm="withdrawRefund()"
    @retry="withdrawRefund(true)"
    @cancel="withdrawing = undefined"
  />

  <SheetDialog
    :open="!!payeeFor"
    :title="t('wallet.payee.title')"
    @close="closePayee"
  >
    <p v-if="savedPayee.data.value">
      {{ t('wallet.payee.onFile') }}
    </p>
    <p
      v-if="savedPayee.error.value"
      role="alert"
    >
      {{ errorText(savedPayee.error.value) }}
    </p>
    <form
      class="stack"
      @submit.prevent="savePayee()"
    >
      <PayeeFields
        v-model="payee"
        :disabled="payeeWrite.busy.value || payeeWrite.uncertain.value"
      />
      <MutationNotice
        :busy="payeeWrite.busy.value"
        :error="payeeWrite.error.value"
        :uncertain="payeeWrite.uncertain.value"
        @retry="savePayee(true)"
      />
      <button
        type="submit"
        class="btn btn-primary"
        :disabled="!payeeComplete || payeeWrite.busy.value || payeeWrite.uncertain.value"
      >
        {{ t('common.submit') }}
      </button>
      <button
        type="button"
        class="btn"
        :disabled="payeeWrite.busy.value || payeeWrite.uncertain.value"
        @click="closePayee"
      >
        {{ t('common.cancel') }}
      </button>
    </form>
  </SheetDialog>
  <SheetDialog
    :open="!!receiptFor"
    :title="t('wallet.receipt.title')"
    :description="t('wallet.receipt.hint')"
    @close="!receiptWrite.busy.value && !receiptWrite.uncertain.value && (receiptFor = undefined)"
  >
    <form
      class="stack"
      novalidate
      @submit.prevent="submitReceipt"
    >
      <div class="field">
        <label
          class="field-label"
          for="wallet-receipt"
        >{{ t('wallet.receipt.label') }}</label>
        <input
          id="wallet-receipt"
          v-model="receipt"
          class="input"
          maxlength="256"
          autocomplete="off"
          :disabled="receiptWrite.busy.value || receiptWrite.uncertain.value"
        >
      </div>
      <MutationNotice
        :busy="receiptWrite.busy.value"
        :error="receiptWrite.error.value"
        :uncertain="receiptWrite.uncertain.value"
        @retry="retryReceipt"
      />
      <div class="form-actions">
        <button
          class="btn btn-primary"
          type="submit"
          :disabled="!receipt.trim() || receiptWrite.busy.value || receiptWrite.uncertain.value"
        >
          {{ t('common.submit') }}
        </button>
        <button
          class="btn"
          type="button"
          :disabled="receiptWrite.busy.value || receiptWrite.uncertain.value"
          @click="receiptFor = undefined"
        >
          {{ t('common.cancel') }}
        </button>
      </div>
    </form>
  </SheetDialog>
</template>

<style scoped>
.check { display: flex; align-items: center; gap: .5rem; }
</style>
