<script setup lang="ts">
import type { DeepReadonly } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Command, Contribution as ContributionData } from '@stuhelper/sdk/domains/storage'
import { useFormat } from '../../app/i18n'
import StatusTag from '../../shared/ui/StatusTag.vue'
import { capacityOf, useCapacityMessage } from './contributionCapacity'

type Contribution = DeepReadonly<ContributionData>
defineProps<{ item: Contribution; account: string; locked: boolean; hasPolicy: boolean }>()
const emit = defineEmits<{
  command: [action: Command['action']]
  edit: [mode: 'configure' | 'renew' | 'reopen']
}>()
const capacityMessage = useCapacityMessage()
const { t, te } = useI18n()
const format = useFormat()
const bytes = (value: number) => format.value.bytes(value)
const label = (prefix: string, value: string) => (te(`${prefix}.${value}`) ? t(`${prefix}.${value}`) : t('contribution.unknown'))
const desired: Record<Contribution['desired_state'], string> = { active: 'resume', paused: 'pause', exiting: 'exit', revoked: 'revoke' }
// "Updated" means the last successful provider quota read, not when the page was loaded.
const observedAt = (item: Contribution) => { const capacity = capacityOf(item); return capacity ? capacity.observed_at : item.observation?.observed_at ?? null }
// A request only needs mentioning while the contribution has not reached it yet.
const settled = (item: Contribution) => item.state === item.desired_state
const leaving = (item: Contribution) => item.desired_state === 'exiting' || item.desired_state === 'revoked'
const mutable = (item: Contribution) => item.desired_state === 'active' || item.desired_state === 'paused'
</script>

<template>
  <article class="card stack">
    <div class="row-between">
      <div class="card-heading">
        <h3><bdi>{{ item.display_label || account }}</bdi></h3>
        <p
          v-if="item.display_label"
          class="subtle"
        >
          <bdi>{{ account }}</bdi>
        </p>
      </div>
      <StatusTag
        v-if="item.state === 'active' && (item.reason === 'capacity_expired' || capacityOf(item)?.status === 'expired')"
        tone="warning"
      >
        {{ t('contribution.pendingCapacity') }}
      </StatusTag>
      <StatusTag
        v-else
        :tone="item.state === 'active' ? 'success' : item.state === 'blocked' ? 'danger' : 'warning'"
      >
        {{ label('contribution.states', item.state) }}
      </StatusTag>
    </div>
    <dl class="facts">
      <div v-if="!settled(item)">
        <dt>{{ t('contribution.requested') }}</dt>
        <dd>{{ t(`contribution.actions.${desired[item.desired_state]}`) }}</dd>
      </div>
      <div>
        <dt>{{ t('contribution.quota') }}</dt>
        <dd>{{ bytes(item.conditions.limit_bytes) }}</dd>
      </div>
      <div>
        <dt>{{ t('contribution.personal') }}</dt>
        <dd>{{ bytes(item.conditions.personal_reserve) }}</dd>
      </div>
      <div>
        <dt>{{ t('contribution.untilLabel') }}</dt>
        <dd>{{ format.dateTime(item.conditions.until) }}</dd>
      </div>
    </dl>
    <p
      v-if="item.reason"
      class="notice notice-warning small"
    >
      {{ item.reason === 'capacity_read_failed' ? capacityMessage(capacityOf(item)) : label('contribution.reasons', item.reason) }}
    </p>
    <template v-if="capacityOf(item)">
      <dl
        v-if="capacityOf(item)?.status === 'available'"
        class="facts"
        :aria-label="t('contribution.provider.title')"
      >
        <div>
          <dt>{{ t('contribution.provider.total') }}</dt>
          <dd>{{ bytes(capacityOf(item)?.total_bytes ?? 0) }}</dd>
        </div>
        <div>
          <dt>{{ t('contribution.provider.used') }}</dt>
          <dd>{{ bytes(capacityOf(item)?.used_bytes ?? 0) }}</dd>
        </div>
        <div>
          <dt>{{ t('contribution.provider.remaining') }}</dt>
          <dd>{{ bytes(capacityOf(item)?.remaining_bytes ?? 0) }}</dd>
        </div>
      </dl>
      <p
        v-else-if="!item.reason"
        class="notice notice-warning small"
      >
        {{ capacityMessage(capacityOf(item)) }}
      </p>
    </template>
    <template v-if="item.observation">
      <dl class="facts">
        <div>
          <dt>{{ t('contribution.used') }}</dt>
          <dd>{{ bytes(item.observation.used_bytes) }}</dd>
        </div>
        <div>
          <dt>{{ t('contribution.reserved') }}</dt>
          <dd>{{ bytes(item.observation.reserved_bytes) }}</dd>
        </div>
        <div>
          <dt>{{ t('contribution.available') }}</dt>
          <dd>{{ bytes(item.observation.available_bytes) }}</dd>
        </div>
      </dl>
      <p
        v-if="leaving(item)"
        class="small"
      >
        {{ t('contribution.remaining', { count: format.number(item.observation.remaining_replicas) }) }}
      </p>
      <p class="subtle">
        {{ observedAt(item) ? t('contribution.observed', { time: format.dateTime(observedAt(item) ?? '') }) : t('contribution.neverObserved') }}
      </p>
    </template>
    <p
      v-if="item.exit_target_at"
      class="small"
    >
      {{ t('contribution.exitTarget', { time: format.dateTime(item.exit_target_at) }) }}
    </p>
    <div class="row">
      <button
        v-if="item.desired_state === 'active'"
        class="btn btn-sm"
        type="button"
        :disabled="locked"
        @click="emit('command', 'pause')"
      >
        {{ t('contribution.actions.pause') }}
      </button>
      <button
        v-if="item.desired_state === 'paused'"
        class="btn btn-sm"
        type="button"
        :disabled="locked"
        @click="emit('command', 'resume')"
      >
        {{ t('contribution.actions.resume') }}
      </button>
      <button
        v-if="item.state === 'exited'"
        class="btn btn-sm"
        type="button"
        :disabled="locked || !hasPolicy"
        @click="emit('edit', 'reopen')"
      >
        {{ t('contribution.actions.reopen') }}
      </button>
      <template v-if="mutable(item)">
        <button
          class="btn btn-sm"
          type="button"
          :disabled="locked || !hasPolicy"
          @click="emit('edit', 'configure')"
        >
          {{ t('contribution.actions.configure') }}
        </button>
        <button
          class="btn btn-sm"
          type="button"
          :disabled="locked || !hasPolicy"
          @click="emit('edit', 'renew')"
        >
          {{ t('contribution.actions.renew') }}
        </button>
        <button
          class="btn btn-sm btn-danger"
          type="button"
          :disabled="locked"
          @click="emit('command', 'exit')"
        >
          {{ t('contribution.actions.exit') }}
        </button>
      </template>
      <button
        v-if="item.state !== 'exited' && item.desired_state !== 'revoked'"
        class="btn btn-sm btn-danger"
        type="button"
        :disabled="locked"
        @click="emit('command', 'revoke')"
      >
        {{ t('contribution.actions.revoke') }}
      </button>
      <button
        v-if="item.state === 'blocked'"
        class="btn btn-sm"
        type="button"
        :disabled="locked"
        @click="emit('command', 'retry')"
      >
        {{ t('contribution.actions.retry') }}
      </button>
    </div>
  </article>
</template>

<style scoped>
.card-heading { min-width: 0; overflow-wrap: anywhere; }
article .facts { grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr)); }
</style>
