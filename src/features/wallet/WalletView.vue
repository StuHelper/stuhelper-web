<script setup lang="ts">
import { Clock3, Coins, Sparkles } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { isolate } from '../../shared/format'
import { useCapabilities } from '../../shared/capabilities'
import { useScopedInfiniteQuery, useScopedQuery } from '../../shared/composables/async'
import { useUrlParam } from '../../shared/pageFilters'
import { queryKeys, staleTimes } from '../../shared/query'
import AsyncState from '../../shared/ui/AsyncState.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import TabBar from '../../shared/ui/TabBar.vue'
import { useErrorText } from '../../shared/ui/messages'
import WalletRewards from './WalletRewards.vue'
import MeLayout from '../account/MeLayout.vue'
import { minorText, useWalletApi, type Entry, type Order } from './api'
import { refundableAmount, stateTone, useWalletFormat } from './walletFormat'
import WalletPurchases from './WalletPurchases.vue'
import WalletRefunds from './WalletRefunds.vue'

// Points and Ivory: balances, what expires, the ledger and orders. Every write is
// confirmed by the user first and sent with an idempotency key, so a repeated tap
// or a retried request never charges twice. Only channels and offers the server
// reports as enabled get an entry point.
const { t, te } = useI18n()
const { format, ivory, points, cny } = useWalletFormat()
const purchases = ref<InstanceType<typeof WalletPurchases>>()
const refunds = ref<InstanceType<typeof WalletRefunds>>()
const errorText = useErrorText()
const api = useWalletApi()
const capabilities = useCapabilities()
const commerce = computed(() => capabilities.status.value === 'ready' && capabilities.has('billing.commerce'))

const summary = useScopedQuery(
  (scope) => queryKeys.billing.wallet(scope),
  (signal) => api.wallet(signal),
  { staleTime: staleTimes.sensitive },
)
const channels = useScopedQuery(
  (scope) => [...queryKeys.scopePrefix(scope), 'billing', 'channels'],
  async signal => (await api.channels(signal)).items.filter(item => item.enabled),
  { enabled: commerce, staleTime: staleTimes.feed },
)
const offers = useScopedQuery(
  (scope) => [...queryKeys.scopePrefix(scope), 'billing', 'offers'],
  async signal => (await api.offers(signal)).items.filter(item => item.enabled),
  { enabled: commerce, staleTime: staleTimes.feed },
)
const label = (key: string, fallback: string) => (te(key) ? t(key) : fallback)
const canWithdraw = (order: Order) => order.kind === 'refund' && (order.state === 'submitted' || order.state === 'awaiting_details')

type Tab = 'ledger' | 'orders' | 'rewards'
const section = useUrlParam('tab', 'ledger')
const tab = computed<Tab>({
  get: () => section.value === 'orders' || section.value === 'rewards' ? section.value : 'ledger',
  set: value => { section.value = value },
})
const tabs = computed(() => (['ledger', 'orders', 'rewards'] as const).map(value => ({ value, label: t(`wallet.tabs.${value}`) })))
const ledger = useScopedInfiniteQuery<Entry>(
  (scope) => queryKeys.billing.ledger(scope),
  (after, signal) => api.ledger(after, signal),
  { immediate: false, staleTime: staleTimes.sensitive },
)
const orders = useScopedInfiniteQuery<Order>(
  (scope) => queryKeys.billing.orders(scope),
  (after, signal) => api.orders(after, signal),
  { immediate: false, staleTime: staleTimes.sensitive },
)
const lists = { ledger, orders }
watch(tab, (value) => { if (value !== 'rewards') void lists[value].reload() }, { immediate: true })
function refreshAll() {
  void summary.reload()
  if (tab.value !== 'rewards') void lists[tab.value].reload()
}

// Signed amounts are isolated so right-to-left text keeps the sign next to the number.
function amountText(entry: Entry) {
  const signed = entry.asset === 'ivory'
    ? format.value.number(minorText(entry.amount), { signDisplay: 'exceptZero', minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : format.value.number(entry.amount, { signDisplay: 'exceptZero' })
  return entry.asset === 'ivory' ? `${isolate(signed)} Ivory` : t('wallet.pointsAmount', { amount: isolate(signed) })
}
function orderTitle(order: Order) {
  if (order.kind === 'topup') return t('wallet.orderTitle.topup', { amount: ivory(order.amount_minor) })
  if (order.kind === 'purchase') return t('wallet.orderTitle.purchase', { points: points(order.points) })
  // Resource unlocks and memberships are paid from one account, either points or Ivory.
  if (order.kind === 'resource_unlock' || order.kind === 'membership') {
    const price = order.account === 'points' ? t('wallet.pointsAmount', { amount: points(order.amount_minor) }) : `${ivory(order.amount_minor)} Ivory`
    return t(`wallet.orderTitle.${order.kind}`, { price })
  }
  return t(`wallet.orderTitle.${order.kind}`, { amount: ivory(order.amount_minor) })
}
</script>

<template>
  <MeLayout
    :title="t('wallet.title')"
    :description="t('wallet.description')"
  >
    <AsyncState
      :status="summary.status.value"
      :error="summary.error.value"
      @retry="summary.reload()"
    >
      <template v-if="summary.data.value">
        <p
          v-if="summary.data.value.frozen"
          class="notice notice-warning"
          role="status"
        >
          {{ t('wallet.frozen') }}
        </p>
        <section
          class="balance"
          :aria-label="t('wallet.balance')"
        >
          <div class="figure">
            <span class="caption light">{{ t('wallet.ivoryBalance') }}</span>
            <p class="big">
              <Coins aria-hidden="true" />{{ ivory(summary.data.value.ivory_minor) }}
            </p>
            <span
              v-if="summary.data.value.frozen_ivory_minor"
              class="light small"
            >{{ t('wallet.frozenIvory', { amount: ivory(summary.data.value.frozen_ivory_minor) }) }}</span>
          </div>
          <div class="figure">
            <span class="caption light">{{ t('wallet.points') }}</span>
            <p class="big">
              <Sparkles aria-hidden="true" />{{ points(summary.data.value.points) }}
            </p>
            <span
              v-if="summary.data.value.debt_points"
              class="light small"
            >{{ t('wallet.debt', { points: points(summary.data.value.debt_points) }) }}</span>
          </div>
          <div class="actions">
            <button
              v-if="commerce && channels.data.value?.length"
              class="btn buy"
              type="button"
              :disabled="summary.data.value.frozen"
              @click="purchases?.openTopup()"
            >
              {{ t('wallet.topup.action') }}
            </button>
            <button
              v-if="commerce && offers.data.value?.length"
              class="btn ghost-light"
              type="button"
              :disabled="summary.data.value.frozen"
              @click="purchases?.openBuy()"
            >
              {{ t('wallet.buy.action') }}
            </button>
          </div>
        </section>
        <ul
          v-if="summary.data.value.nearest_expires_at"
          class="card stack-sm expiring"
          :aria-label="t('wallet.expiringTitle')"
        >
          <li class="row small">
            <Clock3 aria-hidden="true" />{{ t('wallet.nearestExpiry', { date: format.dateTime(summary.data.value.nearest_expires_at) }) }}
          </li>
          <li
            v-if="summary.data.value.expiring_soon_points"
            class="small"
          >
            {{ t('wallet.expiringSoon', { points: points(summary.data.value.expiring_soon_points) }) }}
          </li>
        </ul>
      </template>
    </AsyncState>
    <template v-if="commerce">
      <AsyncState
        v-for="(source, name) in { channels, offers }"
        :key="name"
        :status="source.status.value"
        :error="source.error.value"
        @retry="source.reload()"
      >
        <p
          v-if="name === 'channels' && !source.data.value?.length"
          class="muted small"
        >
          {{ t('wallet.topup.unavailable') }}
        </p>
      </AsyncState>
    </template>

    <TabBar
      v-model="tab"
      :tabs="tabs"
      :label="t('wallet.tabs.label')"
      id-prefix="wallet"
      :panel-id="`wallet-panel-${tab}`"
    />
    <div
      :id="`wallet-panel-${tab}`"
      role="tabpanel"
      :aria-labelledby="`wallet-tab-${tab}`"
    >
      <PagedState
        v-if="tab === 'ledger'"
        :status="ledger.status.value"
        :error="ledger.error.value"
        :count="ledger.items.value.length"
        :next="ledger.next.value"
        :appending="ledger.appending.value"
        :empty-text="t('wallet.emptyLedger')"
        @retry="ledger.reload"
        @more="ledger.loadMore"
      >
        <ul class="group">
          <li
            v-for="entry in ledger.items.value"
            :key="entry.id"
            class="group-row"
          >
            <span class="group-body">
              <span class="group-title">{{ label(`wallet.entryKind.${entry.kind}`, entry.kind) }}</span>
              <span class="group-detail">{{ format.dateTime(entry.created_at) }}</span>
            </span>
            <b
              class="amount"
              :class="{ plus: entry.amount > 0 }"
            >{{ amountText(entry) }}</b>
          </li>
        </ul>
      </PagedState>
      <PagedState
        v-else-if="tab === 'orders'"
        :status="orders.status.value"
        :error="orders.error.value"
        :count="orders.items.value.length"
        :next="orders.next.value"
        :appending="orders.appending.value"
        :empty-text="t('wallet.emptyOrders')"
        @retry="orders.reload"
        @more="orders.loadMore"
      >
        <ul class="list">
          <li
            v-for="order in orders.items.value"
            :key="order.id"
            class="card stack-sm"
          >
            <div class="row-between">
              <b>{{ orderTitle(order) }}</b>
              <StatusTag :tone="stateTone(order.state)">
                {{ t(`wallet.state.${order.state}`) }}
              </StatusTag>
            </div>
            <p class="subtle">
              <template v-if="order.kind === 'topup'">
                {{ t('wallet.paid', { price: cny(order.amount_minor), channel: order.channel }) }} ·
              </template>
              {{ format.dateTime(order.created_at) }}
            </p>
            <p
              v-if="order.reason"
              class="small muted"
            >
              {{ t('wallet.reason', { reason: order.reason }) }}
            </p>
            <p
              v-if="order.failure_code"
              class="small field-error"
            >
              {{ errorText(order.failure_code) }}
            </p>
            <div
              v-if="commerce"
              class="row"
            >
              <button
                v-if="order.kind === 'topup' && order.state === 'awaiting_payment'"
                class="btn btn-sm btn-primary"
                type="button"
                @click="purchases?.resume(order)"
              >
                {{ t('wallet.topup.resume') }}
              </button>
              <button
                v-if="order.kind === 'refund' && ['submitted', 'awaiting_details', 'awaiting_manual'].includes(order.state)"
                class="btn btn-sm"
                type="button"
                @click="refunds?.openPayee(order)"
              >
                {{ t('wallet.payee.title') }}
              </button>
              <button
                v-if="order.kind === 'topup' && refundableAmount(order) > 0"
                class="btn btn-sm"
                type="button"
                @click="refunds?.openRefund(order)"
              >
                {{ t('wallet.refund.action') }}
              </button>
              <button
                v-if="canWithdraw(order)"
                class="btn btn-sm"
                type="button"
                @click="refunds?.openWithdraw(order)"
              >
                {{ t('wallet.refund.withdraw') }}
              </button>
              <button
                v-if="order.kind === 'refund' && order.state === 'awaiting_details'"
                class="btn btn-sm btn-primary"
                type="button"
                @click="refunds?.openReceipt(order)"
              >
                {{ t('wallet.receipt.action') }}
              </button>
            </div>
          </li>
        </ul>
      </PagedState>
      <WalletRewards v-else />
    </div>

    <template v-if="commerce">
      <WalletPurchases
        ref="purchases"
        :channels="channels.data.value ?? []"
        :offers="offers.data.value ?? []"
        :balance="summary.data.value?.ivory_minor ?? 0"
        @refresh="refreshAll"
      />
      <WalletRefunds
        ref="refunds"
        @refresh="refreshAll"
        @reload-orders="orders.reload()"
      />
    </template>
  </MeLayout>
</template>

<style scoped>
.balance { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 1rem 2rem; padding: clamp(1.25rem, 3vw, 1.75rem); border-radius: var(--radius-lg); background: linear-gradient(135deg, #1d1d1f, #3a3a3f); color: #fff; }
.figure { display: grid; gap: .125rem; }
.light { color: rgb(255 255 255 / 72%); }
.big { display: flex; align-items: center; gap: .5rem; font-size: clamp(1.75rem, 1.5rem + 1.6vw, 2.5rem); font-weight: 680; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.big svg { width: .75em; height: .75em; color: #ffcc4d; }
.actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-inline-start: auto; }
.buy { background: #fff; color: #1d1d1f; }
.buy:hover { background: #f0f0f2; color: #1d1d1f; }
.ghost-light { background: rgb(255 255 255 / 14%); color: #fff; }
.ghost-light:hover { background: rgb(255 255 255 / 22%); color: #fff; }
.expiring svg { width: 1rem; height: 1rem; color: var(--c-orange); }
.amount { flex: none; font-variant-numeric: tabular-nums; font-weight: 620; }
.amount.plus { color: var(--success); }
</style>
