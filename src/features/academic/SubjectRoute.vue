<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError } from '../../shared/api/errors'
import { useScopedQuery } from '../../shared/composables/async'
import { staleTimes } from '../../shared/query'
import AsyncState from '../../shared/ui/AsyncState.vue'
import { useAcademic } from './api'
import { subjectAddressPath } from './paths'
import SubjectNotFound from './SubjectNotFound.vue'
import SubjectView from './SubjectView.vue'

const props = defineProps<{ kind: 'course' | 'teacher'; address: string; reference?: boolean }>()
const api = useAcademic()
const route = useRoute()
const router = useRouter()
// Reuse the resolution only for the navigation started by our own replace.
let replacement: { kind: 'course' | 'teacher'; address: string; id: string } | undefined

const target = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'catalog', 'resolve-route', props.kind, props.address, Boolean(props.reference)],
  async (signal) => {
    const { kind, address, reference } = props
    const pending = replacement
    replacement = undefined
    if (!reference && pending?.kind === kind && pending.address === address) return pending.id

    const resolved = reference ? await api.resolution(address, signal) : await api.address(kind, address, signal)
    signal.throwIfAborted()
    if (resolved.object.kind !== kind) throw new ApiError('not_found')
    const id = resolved.object.canonical_id || resolved.object.id
    const current = resolved.object.address_id
    if (current && (reference || current !== address)) {
      const next = { kind, address: current, id }
      replacement = next
      try {
        await router.replace({ path: subjectAddressPath(kind, current), query: route.query, hash: route.hash })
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
