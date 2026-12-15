<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useMutation } from '../../shared/composables/async'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import { useAcademic } from '../academic/api'

const props = defineProps<{ id: string }>()
const emit = defineEmits<{ withdrawn: [] }>()
const { t } = useI18n()
const academic = useAcademic()
const write = useMutation()

async function withdraw() {
  const { id } = props
  const result = write.uncertain.value
    ? await write.retry()
    : await write.run(`withdraw:${id}`, { action: 'vote' as const, vote: 0 }, (body, key) => academic.act(id, body, key))
  if (result) emit('withdrawn')
}
</script>

<template>
  <button
    v-if="!write.uncertain.value"
    class="btn btn-sm btn-ghost"
    type="button"
    :disabled="write.busy.value"
    @click="withdraw"
  >
    {{ t('search.votes.cancel') }}
  </button>
  <MutationNotice
    :busy="write.busy.value"
    :error="write.error.value"
    :uncertain="write.uncertain.value"
    @retry="withdraw"
  />
</template>
