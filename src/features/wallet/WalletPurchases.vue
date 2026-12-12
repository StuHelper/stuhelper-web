<script setup lang="ts">
import QRCode from 'qrcode'
import { useDocumentVisibility } from '@vueuse/core'
import { computed, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { httpsUrl } from '../../shared/urls'
import { errorCode } from '../../shared/api/errors'
import { useRequestScope, useScopedMutation } from '../../shared/composables/async'
import { queryKeys } from '../../shared/query'
import { useLeaveGuard } from '../../shared/composables/leave'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import { toast } from '../../shared/ui/toast'
import { useErrorText } from '../../shared/ui/messages'
import { finalStates, useWalletApi, type Channel, type Offer, type Order } from './api'
import { stateTone, useWalletFormat } from './walletFormat'

const props = defineProps<{ channels: Channel[]; offers: Offer[]; balance: number }>()
const emit = defineEmits<{ refresh: [] }>()
const { t } = useI18n()
const { format, ivory, cny, points } = useWalletFormat()
const errorText = useErrorText()
const api = useWalletApi()

// Top-up: choose a configured channel and amount, confirm the price, then follow the
// payment instruction until the provider confirms the result.
const topupOpen = ref(false)
const channel = ref('')
const amount = ref(0)
const topupWrite = useScopedMutation({ invalidateKeys: (scope) => [queryKeys.billing.wallet(scope), queryKeys.billing.orders(scope)] })
const paying = shallowRef<Order>()
const qr = ref('')
const amounts = computed(() => props.channels.find((item) => item.id === channel.value)?.amounts_minor ?? [])
function openTopup() {
  channel.value = props.channels[0]?.id ?? ''
  amount.value = amounts.value[0] ?? 0
  showPayment()
  topupOpen.value = true
}
watch(channel, () => {
  if (!amounts.value.includes(amount.value)) amount.value = amounts.value[0] ?? 0
})
async function submitTopup() {
  const order = await topupWrite.run(`topup:${channel.value}:${amount.value}`, { channel: channel.value, amount_minor: amount.value }, (body, key) => api.topup(body, key))
  if (order) follow(order)
}
async function retryTopup() {
  const order = await topupWrite.retry()
  // The retried request is the original top-up and returns the same Order.
  if (order) follow(order as Order)
}
function follow(order: Order) {
  if (finalStates.includes(order.state)) settled(order)
  else showPayment(order)
}
function resume(order: Order) {
  channel.value = order.channel
  amount.value = order.amount_minor
  topupOpen.value = true
  follow(order)
}
const instruction = computed(() => paying.value?.payment_instruction)
const paymentUrl = computed(() => instruction.value?.type === 'redirect' ? httpsUrl(instruction.value.content)?.href : undefined)
const qrError = ref(false)
const qrRequest = useRequestScope()
watch(instruction, async (value) => {
  const signal = qrRequest.start()
  qr.value = ''
  qrError.value = false
  if (value?.type !== 'qr_code') return
  try {
    const image = await QRCode.toDataURL(value.content, { margin: 1, width: 240 })
    if (!signal.aborted) qr.value = image
  } catch {
    if (!signal.aborted) qrError.value = true
  }
}, { flush: 'sync' })
const checking = ref(false)
const checkError = ref('')
const paymentCheck = useRequestScope()
function resetPaymentCheck() {
  paymentCheck.cancel()
  checking.value = false
  checkError.value = ''
}
function showPayment(order?: Order) {
  resetPaymentCheck()
  paying.value = order
}
async function check(manual: boolean) {
  const order = paying.value
  if (!topupOpen.value || !order || checking.value || cancelWrite.busy.value || cancelWrite.uncertain.value) return
  const signal = paymentCheck.start()
  checking.value = true
  if (manual) checkError.value = ''
  try {
    const current = await api.refresh(order.id, crypto.randomUUID(), signal)
    if (signal.aborted) return
    paying.value = current
    if (finalStates.includes(current.state)) settled(current)
  } catch (failure) {
    if (!signal.aborted && manual) checkError.value = errorCode(failure)
  } finally {
    if (!signal.aborted) checking.value = false
  }
}
const visibility = useDocumentVisibility()
const cancelWrite = useScopedMutation({ invalidateKeys: (scope) => [queryKeys.billing.wallet(scope), queryKeys.billing.orders(scope)] })
watch(
  () => visibility.value === 'visible' && topupOpen.value && paying.value?.state === 'awaiting_payment'
    && !checking.value && !cancelWrite.busy.value && !cancelWrite.uncertain.value,
  (pending, _, onCleanup) => {
    if (!pending) return
    const timer = setTimeout(() => void check(false), 4000)
    onCleanup(() => clearTimeout(timer))
  },
)
async function cancelPayment() {
  const order = paying.value
  if (!order) return
  resetPaymentCheck()
  const result = await cancelWrite.run(`cancel:${order.id}`, undefined, (_, key) => api.cancel(order.id, key))
  if (result) settled(result)
}
async function retryCancel() {
  const order = await cancelWrite.retry()
  if (order) settled(order as Order)
}
function settled(order: Order) {
  showPayment(order)
  emit('refresh')
  if (order.state === 'succeeded') toast(t('wallet.topup.credited', { amount: ivory(order.amount_minor) }))
}
function closeTopup() {
  if (topupWrite.busy.value || topupWrite.uncertain.value || cancelWrite.busy.value || cancelWrite.uncertain.value) return
  topupOpen.value = false
  showPayment()
}

// Points: spend Ivory on a configured offer after confirming price, points and validity.
const buyOpen = ref(false)
const offer = shallowRef<Offer>()
const buyWrite = useScopedMutation({ invalidateKeys: (scope) => [queryKeys.billing.wallet(scope), queryKeys.billing.orders(scope), queryKeys.billing.ledger(scope)] })
const enough = (item: Offer) => props.balance >= item.amount_minor
const validity = (item: Offer) => (item.valid_seconds ? t('wallet.buy.validUntil', { date: format.value.date(Date.now() + item.valid_seconds * 1000) }) : t('wallet.buy.noExpiry'))
function openBuy() {
  offer.value = props.offers.find(enough) ?? props.offers[0]
  buyOpen.value = true
}
async function submitBuy() {
  const chosen = offer.value
  if (!chosen) return
  const order = await buyWrite.run(`purchase:${chosen.id}:${chosen.version}`, { offer_id: chosen.id, version: chosen.version }, (body, key) => api.purchase(body, key))
  if (order) bought(order)
}
async function retryBuy() {
  const order = await buyWrite.retry()
  if (order) bought(order as Order)
}
function bought(order: Order) {
  emit('refresh')
  if (order.state === 'succeeded') {
    buyOpen.value = false
    toast(t('wallet.buy.done', { points: points(order.points) }))
  } else {
    // A rejected or still-processing purchase stays visible with its state.
    buyOpen.value = false
    toast(t(`wallet.state.${order.state}`))
  }
}

useLeaveGuard(() => [topupWrite, buyWrite, cancelWrite].some(action => action.uncertain.value) ? t('common.leaveUncertain') : '')
defineExpose({ openTopup, openBuy, resume })
</script>

<template>
  <SheetDialog
    :open="topupOpen"
    :title="t('wallet.topup.title')"
    :description="t('wallet.topup.hint')"
    @close="closeTopup"
  >
    <template v-if="!paying">
      <fieldset
        v-if="channels.length > 1"
        class="choices"
      >
        <legend class="field-label">
          {{ t('wallet.topup.channel') }}
        </legend>
        <label
          v-for="item in channels"
          :key="item.id"
          class="check"
        >
          <input
            v-model="channel"
            type="radio"
            :value="item.id"
            :disabled="topupWrite.busy.value || topupWrite.uncertain.value"
          >
          <span>{{ item.id }}</span>
        </label>
      </fieldset>
      <fieldset class="packs">
        <legend class="field-label">
          {{ t('wallet.topup.amount') }}
        </legend>
        <label
          v-for="value in amounts"
          :key="value"
          class="pack"
        >
          <input
            v-model="amount"
            class="visually-hidden"
            type="radio"
            :value="value"
            :disabled="topupWrite.busy.value || topupWrite.uncertain.value"
          >
          <b>{{ ivory(value) }}</b>
          <span>{{ cny(value) }}</span>
        </label>
      </fieldset>
      <p class="small muted">
        {{ t('wallet.topup.confirm', { price: cny(amount), amount: ivory(amount), channel: channel }) }}
      </p>
      <MutationNotice
        :busy="topupWrite.busy.value"
        :error="topupWrite.error.value"
        :uncertain="topupWrite.uncertain.value"
        @retry="retryTopup"
      />
      <div class="form-actions">
        <button
          class="btn btn-primary"
          type="button"
          :disabled="!amount || topupWrite.busy.value || topupWrite.uncertain.value"
          @click="submitTopup"
        >
          {{ t('wallet.topup.pay', { price: cny(amount) }) }}
        </button>
        <button
          class="btn"
          type="button"
          :disabled="topupWrite.busy.value || topupWrite.uncertain.value"
          @click="closeTopup"
        >
          {{ t('common.cancel') }}
        </button>
      </div>
    </template>
    <div
      v-else
      class="stack"
    >
      <p
        role="status"
        class="row-between"
      >
        <span>{{ t('wallet.topup.orderAmount', { price: cny(paying.amount_minor), amount: ivory(paying.amount_minor) }) }}</span>
        <StatusTag :tone="stateTone(paying.state)">
          {{ t(`wallet.state.${paying.state}`) }}
        </StatusTag>
      </p>
      <template v-if="paying.state === 'awaiting_payment' && paying.payment_instruction">
        <img
          v-if="qr"
          class="qr"
          :src="qr"
          :alt="t('wallet.topup.qrAlt', { channel: paying.channel })"
        >
        <a
          v-else-if="paymentUrl"
          class="btn btn-primary"
          :href="paymentUrl"
          target="_blank"
          rel="noopener noreferrer"
        >{{ t('wallet.topup.openPayment', { channel: paying.channel }) }}</a>
        <p
          v-if="qrError || (paying.payment_instruction.type === 'redirect' && !paymentUrl)"
          class="field-error"
          role="alert"
        >
          {{ errorText('incompatible') }}
        </p>
        <p class="small muted">
          {{ t('wallet.topup.expires', { time: format.dateTime(paying.payment_instruction.expires_at) }) }}
        </p>
      </template>
      <p
        v-if="checkError"
        class="field-error"
        role="alert"
      >
        {{ errorText(checkError) }}
      </p>
      <MutationNotice
        :busy="cancelWrite.busy.value"
        :error="cancelWrite.error.value"
        :uncertain="cancelWrite.uncertain.value"
        @retry="retryCancel"
      />
      <div class="form-actions">
        <button
          v-if="paying.state === 'awaiting_payment' || paying.state === 'submitted' || paying.state === 'processing'"
          class="btn btn-primary"
          type="button"
          :disabled="checking"
          @click="check(true)"
        >
          {{ t('wallet.topup.check') }}
        </button>
        <button
          v-if="paying.state === 'awaiting_payment'"
          class="btn"
          type="button"
          :disabled="cancelWrite.busy.value || cancelWrite.uncertain.value"
          @click="cancelPayment"
        >
          {{ t('wallet.topup.cancelOrder') }}
        </button>
        <button
          class="btn"
          type="button"
          @click="closeTopup"
        >
          {{ t('common.close') }}
        </button>
      </div>
    </div>
  </SheetDialog>

  <SheetDialog
    :open="buyOpen"
    :title="t('wallet.buy.title')"
    :description="t('wallet.buy.hint', { amount: ivory(props.balance) })"
    @close="!buyWrite.busy.value && !buyWrite.uncertain.value && (buyOpen = false)"
  >
    <fieldset class="packs">
      <legend class="visually-hidden">
        {{ t('wallet.buy.offer') }}
      </legend>
      <label
        v-for="item in offers"
        :key="item.id"
        class="pack"
        :class="{ short: !enough(item) }"
      >
        <input
          v-model="offer"
          class="visually-hidden"
          type="radio"
          :value="item"
          :disabled="!enough(item) || buyWrite.busy.value || buyWrite.uncertain.value"
        >
        <b>{{ t('wallet.pointsAmount', { amount: points(item.points) }) }}</b>
        <span>{{ t('wallet.buy.price', { amount: ivory(item.amount_minor) }) }}</span>
      </label>
    </fieldset>
    <p
      v-if="offer"
      class="notice notice-info small"
    >
      {{ t('wallet.buy.confirm', { amount: ivory(offer.amount_minor), points: points(offer.points), validity: validity(offer) }) }}
    </p>
    <MutationNotice
      :busy="buyWrite.busy.value"
      :error="buyWrite.error.value"
      :uncertain="buyWrite.uncertain.value"
      @retry="retryBuy"
    />
    <div class="form-actions">
      <button
        class="btn btn-primary"
        type="button"
        :disabled="!offer || !enough(offer) || buyWrite.busy.value || buyWrite.uncertain.value"
        @click="submitBuy"
      >
        {{ t('wallet.buy.submit') }}
      </button>
      <button
        class="btn"
        type="button"
        :disabled="buyWrite.busy.value || buyWrite.uncertain.value"
        @click="buyOpen = false"
      >
        {{ t('common.cancel') }}
      </button>
    </div>
  </SheetDialog>
</template>

<style scoped>
.choices { display: flex; flex-wrap: wrap; gap: .75rem; }
.check { display: flex; align-items: center; gap: .5rem; }
.packs { display: grid; grid-template-columns: repeat(auto-fill, minmax(7rem, 1fr)); gap: .5rem; }
.packs legend { margin-block-end: .5rem; }
.pack { display: grid; gap: .125rem; justify-items: center; padding: 1rem .5rem; border-radius: var(--radius); background: var(--fill); cursor: pointer; transition: box-shadow .2s; }
.pack:has(input:checked) { box-shadow: inset 0 0 0 2px var(--accent); }
.pack:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
.pack.short { opacity: .5; cursor: not-allowed; }
.pack span { color: var(--label-2); font-size: .8125rem; }
.qr { width: min(240px, 100%); margin-inline: auto; border-radius: var(--radius); background: #fff; }
</style>
