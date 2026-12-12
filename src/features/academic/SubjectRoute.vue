<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { resolveSubjectAddress } from './subjectAddress'
import { useScopedQuery } from '../../shared/composables/async'
import { staleTimes } from '../../shared/query'
import AsyncState from '../../shared/ui/AsyncState.vue'
import { useAcademic } from './api'
import SubjectNotFound from './SubjectNotFound.vue'
import SubjectView from './SubjectView.vue'

const props = defineProps<{ kind: 'course' | 'teacher'; address: string; reference?: boolean }>()
const api = useAcademic()
const route = useRoute()
const router = useRouter()
// Reuse the resolution only for the navigation started by our own replace.
let replacement: { kind: 'course' | 'teacher'; path: string; id: string } | undefined

const target = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'catalog', 'resolve-route', props.kind, props.address, Boolean(props.reference)],
  async (signal) => {
    const { kind, address, reference } = props
    const pending = replacement
    replacement = undefined
    if (!reference && pending?.kind === kind && pending.path === route.path) return pending.id

    const { id, path } = await resolveSubjectAddress({ kind, address, reference }, api, signal)
    if (path) {
      const next = { kind, path, id }
      replacement = next
      try {
        await router.replace({ path, query: route.query, hash: route.hash })
      } finally {
        if (replacement === next) replacement = undefined
      }
    }
    return id
  },
  { staleTime: staleTimes.directory },
)
const id = computed(() => target.data.value)
</script>

<template>
  <SubjectView
    v-if="id"
    :id="id"
    :key="`${kind}:${id}`"
    :kind="kind"
  />
  <SubjectNotFound
    v-else-if="target.status.value === 'error' && target.error.value === 'not_found'"
    :kind="kind"
  />
  <AsyncState
    v-else
    skeleton="detail"
    :status="target.status.value"
    :error="target.error.value"
    @retry="target.reload"
  />
</template>
