<script setup lang="ts">
import { watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { ApiError } from '../../shared/api/errors'
import { useAsync } from '../../shared/composables/async'
import AsyncState from '../../shared/ui/AsyncState.vue'
import { readingPaused } from '../../shared/protection'
import { subjectPath, useAcademic } from './api'

// Reviews have no page of their own: a discussion is read and answered inside its review's
// card. A link to a review (from notifications, search, "my reviews" or a shared address)
// opens the course or teacher page with that review pinned at the top, and for a reply,
// its discussion open at the reply.
const props = defineProps<{ id: string }>()
const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const api = useAcademic()

const resolved = useAsync(async (signal) => {
  const entry = await api.review(props.id, signal)
  const root = entry.root_id === entry.id ? entry : await api.review(entry.root_id, signal)
  const kind = root.kind === 'mentor' ? 'teacher' : 'course'
  const target = (await api.resolution(root.target_id, signal)).object
  signal.throwIfAborted()
  if (target.kind !== kind) throw new ApiError('not_found')
  const query: Record<string, string> = { review: root.id }
  if (typeof route.query.lang === 'string') query.lang = route.query.lang
  if (entry.id !== root.id) query.reply = entry.id
  if (root.kind === 'mentor') query.tab = 'mentor'
  await router.replace({ path: subjectPath(target), query })
  return true
})
watch(() => props.id, () => void resolved.reload(), { immediate: true })
</script>

<template>
  <div class="stack">
    <p
      v-if="readingPaused"
      class="protect-hidden"
      role="status"
    >
      {{ t('academic.protect.hidden') }}
    </p>
    <AsyncState
      skeleton="detail"
      :status="resolved.status.value"
      :error="resolved.error.value"
      @retry="resolved.reload"
    >
      <p class="muted">
        {{ t('common.loading') }}
      </p>
    </AsyncState>
  </div>
</template>
