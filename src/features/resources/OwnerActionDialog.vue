<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation } from '../../shared/composables/async'
import ConfirmDialog from '../../shared/ui/ConfirmDialog.vue'
import { useResourcesApi, type Resource } from './api'
import type { OwnerAction } from './ownerActions'

// Confirms and runs one of the owner's direct actions (see ownerActions.ts).
const props = defineProps<{ resource?: Resource; action?: OwnerAction }>()
const emit = defineEmits<{ close: []; done: [action: OwnerAction] }>()
const { t } = useI18n()
const api = useResourcesApi()
const write = useMutation()
const open = computed(() => !!props.resource && !!props.action)

async function confirm() {
  const { resource, action } = props
  if (!resource || !action) return
  const result = action === 'withdraw'
    ? await write.run(`withdraw:${resource.id}:${resource.revision}`, { revision: resource.revision }, (body, key) => api.withdrawProposal(resource.id, body, key))
    : await write.run(`delete:${resource.id}:${resource.revision}`, resource.revision, (revision, key) => api.deleteDraft(resource.id, revision, key))
  if (result) emit('done', action)
}

async function retry() {
  const result = await write.retry()
  if (result && props.action) emit('done', props.action)
}

function cancel() {
  write.dismiss()
  emit('close')
}
</script>

<template>
  <ConfirmDialog
    :open="open"
    :title="action ? t(`resources.owner.${action}Title`) : ''"
    :message="action ? t(`resources.owner.${action}Text`) : ''"
    :confirm-label="action ? t(`resources.owner.${action}`) : ''"
    :danger="action === 'delete'"
    :busy="write.busy.value"
    :error="write.error.value"
    :uncertain="write.uncertain.value"
    @confirm="void confirm()"
    @retry="void retry()"
    @cancel="cancel"
  />
</template>
