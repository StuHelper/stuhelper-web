<script setup lang="ts">
import type { Statistics } from '@stuhelper/sdk/domains/storage'
import type { DeepReadonly } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'

defineProps<{ statistics: DeepReadonly<Statistics> | null; publicError: string | null; loading: boolean }>()
const emit = defineEmits<{ retry: [] }>()
const { t } = useI18n()
const format = useFormat()
const bytes = (value: number) => format.value.bytes(value)
</script>

<template>
  <section
    class="card stack"
    aria-labelledby="contribution-summary"
  >
    <h2 id="contribution-summary">
      {{ t('contribution.summary') }}
    </h2>
    <ErrorNotice
      v-if="publicError"
      :code="publicError"
      @retry="emit('retry')"
    />
    <template v-if="statistics">
      <dl class="facts metrics">
        <div>
          <dt>{{ t('contribution.declared') }}</dt>
          <dd>{{ bytes(statistics.declared_bytes) }}</dd>
        </div>
        <div>
          <dt>{{ t('contribution.available') }}</dt>
          <dd>{{ bytes(statistics.available_bytes) }}</dd>
        </div>
        <div>
          <dt>{{ t('contribution.used') }}</dt>
          <dd>{{ bytes(statistics.used_bytes) }}</dd>
        </div>
      </dl>
      <p
        v-if="statistics.status !== 'current'"
        class="notice notice-warning small"
      >
        {{ t('contribution.partial') }}
      </p>
      <p class="subtle">
        {{ t('contribution.observed', { time: format.dateTime(statistics.generated_at) }) }}
      </p>
    </template>
    <p
      v-else-if="loading"
      class="subtle"
    >
      {{ t('common.loading') }}
    </p>
  </section>
</template>

<style scoped>
.metrics { gap: 1.25rem; grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr)); }
.metrics dd { font-size: clamp(1.625rem, 1.3rem + 1.4vw, 2.25rem); font-weight: 700; line-height: 1.1; letter-spacing: var(--tracking-title); }
</style>
