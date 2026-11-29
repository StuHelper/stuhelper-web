<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { LoadStatus } from '../composables/async'
import EmptyState from './EmptyState.vue'
import ErrorNotice from './ErrorNotice.vue'
import PageSkeleton from './PageSkeleton.vue'

const props = withDefaults(defineProps<{ status: LoadStatus; skeleton?: 'list' | 'detail' | 'bands'; error?: string; empty?: boolean; emptyText?: string; retryLabel?: string; notFoundRetryMessage?: string }>(), { skeleton: 'list', error: '', empty: false, emptyText: '', retryLabel: '', notFoundRetryMessage: '' })
const emit = defineEmits<{ retry: [] }>()
const { t } = useI18n()
// Once content has been shown, a reload keeps it in place until the new value arrives
// (the loaders keep their last value while loading), so switching a range, a filter or
// a page refresh changes the content in place instead of flashing a skeleton.
const shown = ref(false)
watch(() => props.status, (status) => { if (status === 'ready') shown.value = true; else if (status !== 'loading') shown.value = false }, { immediate: true })
</script>

<template>
  <PageSkeleton
    v-if="status === 'loading' && !shown"
    :variant="skeleton"
  />
  <ErrorNotice
    v-else-if="status === 'error'"
    :code="error"
    :retry-label="retryLabel"
    :not-found-retry-message="notFoundRetryMessage"
    @retry="emit('retry')"
  />
  <template v-else-if="status === 'ready' || status === 'loading'">
    <slot
      v-if="empty"
      name="empty"
    >
      <EmptyState :text="emptyText || t('common.empty')" />
    </slot>
    <slot v-else />
  </template>
</template>
