<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { useScopedInfiniteQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import PagedState from '../../shared/ui/PagedState.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import { useWalletApi, type Reward, type RewardRule } from './api'

const { t } = useI18n()
const format = useFormat()
const api = useWalletApi()
const rewards = useScopedInfiniteQuery<Reward>(
  (scope) => [...queryKeys.scopePrefix(scope), 'billing', 'rewards'],
  (after, signal) => api.rewards(after, signal),
  { staleTime: staleTimes.feed },
)
const rules = useScopedInfiniteQuery<RewardRule>(
  (scope) => [...queryKeys.scopePrefix(scope), 'billing', 'reward-rules'],
  (after, signal) => api.rewardRules(after, signal),
  { staleTime: staleTimes.dictionaries },
)

const points = (value: number) => t('wallet.pointsAmount', { amount: format.value.number(value) })
function ruleLabel(id: string) {
  const generated = /^rule-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(id)
  return generated ? t('wallet.rewards.platformReward') : id
}
const durationUnits = [['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]] as const
function duration(seconds: number) {
  const [unit, size] = durationUnits.find(([, size]) => seconds % size === 0) ?? durationUnits[3]
  return format.value.number(seconds / size, { style: 'unit', unit, unitDisplay: 'long' })
}
</script>

<template>
  <div class="stack">
    <section
      class="stack-sm"
      aria-labelledby="reward-history-title"
    >
      <h2
        id="reward-history-title"
        class="d-title"
      >
        {{ t('wallet.rewards.history') }}
      </h2>
      <PagedState
        :status="rewards.status.value"
        :error="rewards.error.value"
        :count="rewards.items.value.length"
        :next="rewards.next.value"
        :appending="rewards.appending.value"
        :empty-text="t('wallet.rewards.emptyHistory')"
        @retry="rewards.reload"
        @more="rewards.loadMore"
      >
        <ul class="list">
          <li
            v-for="reward in rewards.items.value"
            :key="reward.event_id"
            class="card stack-sm"
          >
            <div class="row-between">
              <bdi>{{ ruleLabel(reward.rule_id) }}</bdi>
              <StatusTag :tone="reward.revoked ? 'warning' : reward.state === 'granted' ? 'success' : 'neutral'">
                {{ t(`wallet.rewards.state.${reward.revoked ? 'revoked' : reward.state}`) }}
              </StatusTag>
            </div>
            <p class="small muted">
              {{ format.dateTime(reward.occurred_at) }} · {{ points(reward.points) }}
            </p>
            <template v-if="reward.revoked">
              <p class="small">
                {{ t('wallet.rewards.recovery', { removed: points(reward.revoked_points ?? 0), debt: points(reward.debt_points ?? 0) }) }}
              </p>
              <p
                v-if="reward.revoke_reason"
                class="small muted"
              >
                {{ t('wallet.reason', { reason: reward.revoke_reason }) }}
              </p>
            </template>
          </li>
        </ul>
      </PagedState>
    </section>

    <section
      class="stack-sm"
      aria-labelledby="reward-rules-title"
    >
      <h2
        id="reward-rules-title"
        class="d-title"
      >
        {{ t('wallet.rewards.rules') }}
      </h2>
      <PagedState
        :status="rules.status.value"
        :error="rules.error.value"
        :count="rules.items.value.length"
        :next="rules.next.value"
        :appending="rules.appending.value"
        :empty-text="t('wallet.rewards.emptyRules')"
        @retry="rules.reload"
        @more="rules.loadMore"
      >
        <ul class="list">
          <li
            v-for="rule in rules.items.value"
            :key="rule.id"
            class="card stack-sm"
          >
            <div class="row-between">
              <bdi>{{ ruleLabel(rule.id) }}</bdi>
              <span>{{ points(rule.points) }}</span>
            </div>
            <p class="small">
              {{ t(rule.object_scoped ? 'wallet.rewards.objectLimit' : 'wallet.rewards.accountLimit', { limit: format.number(rule.limit), period: duration(rule.period_seconds) }) }}
            </p>
            <p class="small muted">
              {{ rule.valid_seconds ? t('wallet.rewards.validity', { period: duration(rule.valid_seconds) }) : t('wallet.buy.noExpiry') }}
            </p>
            <p
              v-if="rule.remaining_count !== null && rule.granted_count !== null"
              class="small"
            >
              {{ t('wallet.rewards.progress', { granted: format.number(rule.granted_count), remaining: format.number(rule.remaining_count) }) }}
            </p>
          </li>
        </ul>
      </PagedState>
    </section>
  </div>
</template>
