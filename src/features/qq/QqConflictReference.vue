<script setup lang="ts">
import { Copy } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import { toast } from '../../shared/ui/toast'

const props = defineProps<{ reference: string }>()
const { t } = useI18n()

async function copy() {
  try {
    await navigator.clipboard.writeText(props.reference)
    toast(t('qq.conflict.copied'))
  } catch {
    toast(t('qq.conflict.copyFailed'))
  }
}
</script>

<template>
  <span class="row subtle small">
    <span>{{ t('qq.conflict.reference') }}</span>
    <bdi dir="ltr">{{ reference }}</bdi>
    <button
      class="btn btn-sm btn-icon plain"
      type="button"
      :aria-label="t('qq.conflict.copy', { reference })"
      :title="t('qq.conflict.copy', { reference })"
      @click="copy"
    >
      <Copy aria-hidden="true" />
    </button>
  </span>
</template>
