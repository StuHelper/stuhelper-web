<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { useLeaveGuard } from '../../shared/composables/leave'
import { useMutation, useRequestScope, useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import ConfirmDialog from '../../shared/ui/ConfirmDialog.vue'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import { toast } from '../../shared/ui/toast'
import { useErrorText } from '../../shared/ui/messages'
import { finalStates, minorText, quotedAmount, useWalletApi, type Order, type PayAccount, type UnlockQuote } from '../wallet/api'

// Buy access to one restricted resource. Paying and receiving access are two steps:
// billing takes the payment, then the resources module grants access. The panel only
// reports success once access is granted, and reports a refund when the resource can no
// longer be delivered.
const props = defineProps<{ resourceId: string }>()
const emit = defineEmits<{ unlocked: [] }>()
const { t } = useI18n()
const format = useFormat()
const errorText = useErrorText()
const wallet = useWalletApi()

const price = useScopedQuery(
  (scope) => [...queryKeys.scopePrefix(scope), 'billing', 'resource-price', props.resourceId],
  (signal) => wallet.resourcePrice(props.resourceId, signal),
  { staleTime: staleTimes.sensitive },
)
const balance = useScopedQuery(
  (scope) => queryKeys.billing.wallet(scope),
  (signal) => wallet.wallet(signal),
  { staleTime: staleTimes.sensitive },
)
const accounts = computed<PayAccount[]>(() => {
  const value = price.data.value
  if (!value) return []
  return [...(value.points ? ['points' as const] : []), ...(value.ivory_minor ? ['ivory' as const] : [])]
})
const account = ref<PayAccount>('points')
watch(accounts, (list) => {
  const first = list[0]
  if (first && !list.includes(account.value)) account.value = first
}, { immediate: true })
// Ivory is a product name and stays untranslated, as on the wallet page.
const ivory = (minor: number) => `${minorText(minor)} Ivory`
const formatPrice = (kind: PayAccount, amount: number) => kind === 'points' ? t('wallet.pointsAmount', { amount: format.value.number(amount) }) : ivory(amount)
const priceText = (kind: PayAccount) => formatPrice(kind, quotedAmount(price.data.value, kind))
function balanceText(kind: PayAccount) {
  const have = balance.data.value
  return have ? formatPrice(kind, quotedAmount(have, kind)) : ''
}
const currentBalanceText = computed(() => balanceText(account.value))
const quote = shallowRef<UnlockQuote>()
const confirmMessage = computed(() => {
  const chosen = quote.value
  if (!chosen) return ''
  const price = formatPrice(chosen.account, chosen.expected_amount)
  const balance = balanceText(chosen.account)
  return balance ? t('resources.unlock.confirmMessageWithBalance', { price, balance }) : t('resources.unlock.confirmMessage', { price })
})

const write = useMutation()
const locked = computed(() => write.busy.value || write.uncertain.value)
useLeaveGuard(() => write.uncertain.value ? t('common.leaveUncertain') : '')
const order = ref<Order>()
const waiting = ref(false)
const tracking = useRequestScope()
let timer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(timer))

// Missing amount for an insufficient balance, from the server's price and balance.
const missing = computed(() => {
  const value = price.data.value
  const have = balance.data.value
  if (!value || !have) return ''
  const kind = account.value
  const gap = quotedAmount(value, kind) - quotedAmount(have, kind)
  return gap > 0 ? formatPrice(kind, gap) : ''
})
watch(() => write.error.value, (code) => {
  if (code === 'billing_insufficient_funds') void balance.reload()
  if (code === 'billing_already_accessible') emit('unlocked')
  if (code === 'billing_price_changed') void price.reload()
})

function confirm() {
  const amount = quotedAmount(price.data.value, account.value)
  if (!amount || locked.value) return
  quote.value = { resource_id: props.resourceId, account: account.value, expected_amount: amount }
}
async function buy() {
  const chosen = quote.value
  if (!chosen || locked.value) return
  quote.value = undefined
  const signal = startTracking()
  const result = await write.run(`unlock:${chosen.resource_id}:${chosen.account}`, chosen, (body, key) => wallet.unlockResource(body, key))
  if (result) track(result, 0, signal)
}
async function retry() {
  if (write.busy.value) return
  const signal = startTracking()
  const result = await write.retry()
  if (result) track(result as Order, 0, signal)
}

function startTracking() {
  clearTimeout(timer)
  return tracking.start()
}
// Poll the order until access is granted or the payment is returned; wait up to about a minute.
function track(current: Order, attempt: number, signal: AbortSignal) {
  if (signal.aborted) return
  order.value = current
  if (current.state === 'fulfilled') {
    waiting.value = false
    toast(t('resources.unlock.done'))
    emit('unlocked')
    return
  }
  if (finalStates.includes(current.state)) {
    waiting.value = false
    return
  }
  waiting.value = true
  if (attempt >= 12) { waiting.value = false; return }
  timer = setTimeout(() => {
    wallet.order(current.id, signal).then((next) => track(next, attempt + 1, signal), () => {
      // Keep the paid order on screen; a failed status read does not mean the purchase failed.
      track(current, attempt + 1, signal)
    })
  }, Math.min(1000 * 2 ** Math.min(attempt, 3), 5000))
}
const pending = computed(() => order.value && !finalStates.includes(order.value.state))
</script>

<template>
  <section
    class="card stack"
    aria-labelledby="unlock-title"
  >
    <h2
      id="unlock-title"
      class="d-title"
    >
      {{ t('resources.unlock.title') }}
    </h2>
    <p class="muted small">
      {{ t('resources.unlock.hint') }}
    </p>
    <p
      v-if="price.status.value === 'loading'"
      class="subtle"
    >
      {{ t('common.loading') }}
    </p>
    <ErrorNotice
      v-else-if="price.status.value === 'error'"
      :code="price.error.value"
      @retry="price.reload"
    />
    <template v-else-if="accounts.length && !order">
      <fieldset
        class="stack-sm"
        :disabled="locked"
      >
        <legend class="small">
          {{ t('resources.unlock.payWith') }}
        </legend>
        <label
          v-for="kind in accounts"
          :key="kind"
          class="check"
        >
          <input
            v-model="account"
            type="radio"
            name="unlock-account"
            :value="kind"
          >
          <span>{{ priceText(kind) }}</span>
        </label>
      </fieldset>
      <p
        v-if="currentBalanceText"
        class="muted small"
      >
        {{ t('resources.unlock.currentBalance', { balance: currentBalanceText }) }}
      </p>
      <p
        v-if="write.error.value"
        class="notice notice-error"
        role="alert"
      >
        <span v-if="write.error.value === 'billing_insufficient_funds'">{{ missing ? t('resources.unlock.short', { amount: missing }) : t('resources.unlock.insufficient', { account: account === 'points' ? t('wallet.points') : 'Ivory' }) }}</span>
        <span v-else-if="write.error.value === 'billing_price_changed'">{{ t('wallet.priceChanged') }}</span>
        <span v-else>{{ errorText(write.error.value) }}</span>
        <RouterLink
          v-if="write.error.value === 'billing_insufficient_funds'"
          class="btn btn-sm"
          to="/me/wallet"
        >
          {{ t('resources.unlock.toWallet') }}
        </RouterLink>
        <button
          v-else-if="write.uncertain.value"
          class="btn btn-sm"
          type="button"
          @click="void retry()"
        >
          {{ t(write.error.value === 'write_response_unrecognized' ? 'common.refresh' : 'common.retry') }}
        </button>
      </p>
      <div class="row">
        <button
          class="btn btn-primary"
          type="button"
          :disabled="locked"
          @click="confirm"
        >
          {{ t('resources.unlock.buy', { price: priceText(account) }) }}
        </button>
      </div>
      <ConfirmDialog
        :open="!!quote"
        :title="t('resources.unlock.confirmTitle')"
        :message="confirmMessage"
        :busy="write.busy.value"
        @confirm="void buy()"
        @cancel="quote = undefined"
      />
    </template>
    <p
      v-else-if="!accounts.length"
      class="notice notice-info"
    >
      {{ t('resources.unlock.noPrice') }}
    </p>
    <template v-if="order">
      <p
        v-if="pending"
        class="notice notice-info"
        role="status"
      >
        {{ waiting ? t('resources.unlock.granting') : t('resources.unlock.paid') }}
        <button
          v-if="!waiting"
          type="button"
          class="btn btn-sm"
          @click="track(order, 0, startTracking())"
        >
          {{ t('common.refresh') }}
        </button>
        <RouterLink
          class="btn btn-sm"
          to="/me/wallet"
        >
          {{ t('resources.unlock.viewOrder') }}
        </RouterLink>
      </p>
      <p
        v-else-if="order.state === 'refunded'"
        class="notice notice-warning"
        role="alert"
      >
        {{ t('resources.unlock.refunded') }}
      </p>
      <p
        v-else-if="order.state !== 'fulfilled'"
        class="notice notice-error"
        role="alert"
      >
        {{ t(`wallet.state.${order.state}`) }}
      </p>
    </template>
  </section>
</template>

<style scoped>
fieldset { border: 0; margin: 0; padding: 0; }
.check { display: flex; align-items: center; gap: .5rem; }
</style>
