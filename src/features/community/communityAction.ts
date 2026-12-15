import { computed, onScopeDispose, shallowReactive, watch } from 'vue'
import { createRetainedMutation } from '../../shared/composables/async'
import { useQueryScope } from '../../shared/query'

type Target = { kind: 'post' | 'comment' | 'boya_material'; id: string }
type Write = ReturnType<typeof createRetainedMutation>

// Only lightweight actions can move to another target while a receipt is unknown.
// Each target keeps its own SDK snapshot and key for an explicit retry.
export function useCommunityAction(action: 'like' | 'collect' | 'comment' | 'report', target: () => Target | undefined) {
  const scope = useQueryScope()
  const writes = shallowReactive(new Map<string, Write>())
  const key = computed(() => {
    const item = target()
    const { principalId, schoolId } = scope.value
    return JSON.stringify([principalId, schoolId, action, item?.kind, item?.id])
  })
  const current = computed(() => writes.get(key.value))
  watch([() => scope.value.principalId, () => scope.value.schoolId], () => writes.clear(), { flush: 'sync' })
  onScopeDispose(() => writes.clear())

  async function settle<R>(send: (write: Write, signature: string) => Promise<R>) {
    if (!target()?.id || current.value?.busy.value) return
    const signature = key.value
    const write = current.value ?? createRetainedMutation()
    writes.set(signature, write)
    const result = await send(write, signature)
    if (writes.get(signature) !== write) return
    const active = current.value === write
    if (!write.uncertain.value && (!active || !write.error.value)) writes.delete(signature)
    if (active) return result
  }

  return {
    busy: computed(() => current.value?.busy.value ?? false),
    uncertain: computed(() => current.value?.uncertain.value ?? false),
    error: computed(() => current.value?.error.value ?? ''),
    run: <B, R>(body: B, send: (body: B, key: string) => Promise<R>) =>
      settle((write, signature) => write.run(signature, body, send)),
    retry: () => settle(write => write.retry()),
    dismiss: () => current.value?.dismiss(),
  }
}
