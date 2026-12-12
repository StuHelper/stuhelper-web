<script setup lang="ts">
import type { Operation } from '@stuhelper/sdk/domains/storage'
import { computed, type DeepReadonly } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { useErrorText } from '../../shared/ui/messages'

const props = defineProps<{
  pending: DeepReadonly<Operation> | null
  uncertain: boolean
  sending: boolean
  error: string | null
  capacityRejection: string | null
}>()
const emit = defineEmits<{ submit: []; cancel: [] }>()
const { t } = useI18n()
const format = useFormat()
const errorText = useErrorText()
const bytes = (value: number) => format.value.bytes(value)
const action = computed(() => (props.pending?.kind === 'command' ? props.pending.body.action : props.pending?.kind === 'retry' ? 'retry' : 'create'))
</script>

<template>
  <SheetDialog
    :open="!!pending"
    :title="t('contribution.confirm', { action: t(`contribution.actions.${action}`) })"
    @close="emit('cancel')"
  >
    <div
      v-if="pending"
      class="stack"
    >
      <p class="small">
        {{ t(action === 'exit' ? 'contribution.exitHint' : action === 'revoke' ? 'contribution.revokeHint' : 'contribution.confirmHint') }}
      </p>
      <p
        v-if="pending.kind !== 'retry' && pending.body.conditions"
        class="small"
      >
        {{ t('contribution.reviewConditions', { limit: bytes(pending.body.conditions.limit_bytes), reserve: bytes(pending.body.conditions.personal_reserve), until: format.dateTime(pending.body.conditions.until) }) }}
      </p>
      <p
        v-if="pending.kind !== 'retry' && pending.body.display_label !== undefined"
        class="small"
      >
        <template v-if="pending.body.display_label">
          {{ t('contribution.reviewLabel') }}<bdi>{{ pending.body.display_label }}</bdi>
        </template>
        <template v-else>
          {{ t('contribution.reviewLabelCleared') }}
        </template>
      </p>
      <p
        v-if="error"
        class="notice notice-error"
        role="alert"
      >
        {{ capacityRejection ? t(`contribution.provider.errors.${capacityRejection}`) : errorText(error) }}
      </p>
      <p
        v-if="uncertain"
        class="notice notice-warning"
        role="status"
      >
        {{ t('common.uncertain') }}
      </p>
      <div class="form-actions">
        <button
          class="btn btn-primary"
          type="button"
          :disabled="sending"
          @click="emit('submit')"
        >
          {{ t(uncertain ? 'common.retryOriginal' : 'common.confirm') }}
        </button>
        <button
          v-if="!uncertain"
          class="btn"
          type="button"
          :disabled="sending"
          @click="emit('cancel')"
        >
          {{ t('common.cancel') }}
        </button>
      </div>
    </div>
  </SheetDialog>
</template>
