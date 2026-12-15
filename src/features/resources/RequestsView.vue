<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { createRetainedMutation, useScopedInfiniteQuery, useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import MeLayout from '../account/MeLayout.vue'
import { useSession } from '../../shared/session'
import { useResourcesApi, type Receipt } from './api'
import RequestForm from './RequestForm.vue'
import { acceptedRequest, hasRequestDraft, requestDraft, requestDraftPending } from './requestDrafts'
import SideDrawer from '../../shared/ui/SideDrawer.vue'

const { t } = useI18n()
const format = useFormat()
const api = useResourcesApi()
const route = useRoute()
const router = useRouter()
const session = useSession()
const owner = computed(() => session.session.value?.profile.id)
const selected = computed(() => typeof route.query.request === 'string' ? route.query.request : '')
const detail = useScopedQuery(
  (scope) => [...queryKeys.scopePrefix(scope), 'resources', 'request', selected.value],
  (signal) => selected.value ? api.request(selected.value, signal) : Promise.resolve(null),
  { immediate: false, staleTime: staleTimes.sensitive },
)
const open = detail.data

// Each receipt keeps its own retry write, so a retry of unknown outcome stays with that receipt
// (same body and key) when the panel closes or another receipt is opened.
const retries = new Map<string, ReturnType<typeof createRetainedMutation>>()
const retrying = computed(() => {
  const id = open.value?.id ?? ''
  let write = retries.get(id)
  if (!write) {
    write = createRetainedMutation()
    retries.set(id, write)
  }
  return write
})
const appealKey = (receipt: Receipt) => `appeal:${receipt.id}:${receipt.task_id ?? ''}`
const appealing = ref(false)
const complaining = ref(false)
const receipts = useScopedInfiniteQuery(
  (scope) => [...queryKeys.scopePrefix(scope), 'resources', 'requests'],
  async (after, signal) => {
    const page = await api.requests({ after }, signal)
    return { items: page.items, next: page.next_cursor }
  },
  { immediate: false, staleTime: staleTimes.feed },
)
function selectReceipt(id?: string) {
  void router.replace({ query: { ...route.query, request: id } })
}

// Clear the selection before the routed page remounts on an account change.
watch([selected, owner], ([id, account], [, previous]) => {
  if (previous && previous !== account) {
    detail.clear()
    if (id) selectReceipt()
  } else if (id && account) void detail.reload()
  else detail.clear()
}, { immediate: true, flush: 'sync' })

// Reopen a saved draft, an accepted appeal or the original write of unknown outcome.
watch(open, (receipt) => {
  if (receipt) {
    const key = appealKey(receipt)
    appealing.value = !!acceptedRequest(key) || (hasRequestDraft(key) && (!!receipt.can_appeal || requestDraftPending(key)))
  } else appealing.value = false
})

function settle(id: string, result: Receipt | undefined) {
  if (result && open.value?.id === id) open.value = result
}
async function retry() {
  const current = open.value
  if (!current) return
  const write = retrying.value
  settle(current.id, await write.run(`request:${current.id}:retry`, {}, (body, key) => api.retryRequest(current.id, body, key)))
}
async function retryOriginal() {
  const current = open.value
  if (!current) return
  settle(current.id, await retrying.value.retry() as Receipt | undefined)
}

// An appeal may be answered after its panel was closed and the form unmounted. The kept record
// receives the receipt either way, so the list follows the records of the forms opened here
// instead of the form's `saved` event.
// Only a change from "not accepted" to accepted reloads the list: following a receipt that was
// already accepted earlier leaves the list (and its loaded pages) as it is.
const followed = ref<string[]>([])
const seen = new Map<string, string>()
watch(() => (appealing.value && open.value?.resource_id && open.value.task_id ? appealKey(open.value) : ''), (key) => {
  if (!key || followed.value.includes(key)) return
  requestDraft(key, 'appeal')
  seen.set(key, acceptedRequest(key)?.id ?? '')
  followed.value = [...followed.value, key]
})
watch(() => followed.value.map((key) => acceptedRequest(key)?.id ?? ''), (now) => {
  let changed = false
  followed.value.forEach((key, index) => {
    const id = now[index] ?? ''
    if (id && seen.get(key) !== id) changed = true
    seen.set(key, id)
  })
  if (changed) void receipts.reload()
})

// Another account (sign-out, or the session turning out to be someone else): close the panel and
// the forms, drop what this page read or is still reading for the old account, and read the list
// again. The session store has already cleared the kept forms (clearRequestDrafts).
watch(owner, (id) => {
  complaining.value = false
  retries.clear()
  followed.value = []
  seen.clear()
  if (id) void receipts.reload()
  else receipts.clear()
}, { immediate: true })

function tone(state: Receipt['state']) {
  return state === 'applied' ? 'success' : state === 'failed' ? 'danger' : 'warning'
}
</script>

<template>
  <MeLayout
    :title="t('me.requests')"
    :description="t('me.requestsIntro')"
  >
    <template #actions>
      <button
        type="button"
        class="btn"
        :aria-expanded="complaining"
        @click="complaining = !complaining"
      >
        {{ t('resources.detail.complain') }}
      </button>
    </template>
    <div class="stack-lg">
      <RequestForm
        v-if="complaining"
        @saved="receipts.reload"
      />
      <PagedState
        :status="receipts.status.value"
        :error="receipts.error.value"
        :count="receipts.items.value.length"
        :next="receipts.next.value"
        :appending="receipts.appending.value"
        :empty-text="t('me.requestsEmpty')"
        @retry="receipts.reload"
        @more="receipts.loadMore"
      >
        <!-- One request per row: the resource (or, without one, the request type) first, then
             type · time · state. "Check status" opens the details in a side panel (a sheet on
             phones) next to the list instead of below it. -->
        <ul class="rows">
          <li
            v-for="item in receipts.items.value"
            :key="item.id"
          >
            <div class="row-item request-row">
              <div class="row-main">
                <span
                  class="row-title ugc"
                  dir="auto"
                >{{ item.resource_title || t(`resources.request.kinds.${item.kind ?? 'complaint'}`) }}</span>
                <p class="row-meta">
                  <span
                    v-if="item.resource_title"
                    class="wrap"
                  >{{ t(`resources.request.kinds.${item.kind ?? 'complaint'}`) }}<template v-if="item.category"> · {{ t(`violation.categories.${item.category}.name`) }}</template></span>
                  <span
                    v-else-if="item.category"
                    class="wrap"
                  >{{ t(`violation.categories.${item.category}.name`) }}</span>
                  <span>{{ format.dateTime(item.created_at) }}</span>
                  <span><StatusTag :tone="tone(item.state)">{{ t(`resources.request.state.${item.state}`) }}</StatusTag></span>
                </p>
              </div>
              <div class="row-end">
                <button
                  class="btn btn-sm status-button"
                  type="button"
                  :aria-label="`${t('me.checkStatus')} · ${item.resource_title || t(`resources.request.kinds.${item.kind ?? 'complaint'}`)}`"
                  @click="selectReceipt(item.id)"
                >
                  {{ t('me.checkStatus') }}
                </button>
              </div>
            </div>
          </li>
        </ul>
      </PagedState>

      <SideDrawer
        :open="!!selected && !!owner"
        :title="open ? t(`resources.request.kinds.${open.kind ?? 'complaint'}`) : t('me.checkStatus')"
        @close="selectReceipt()"
      >
        <p
          v-if="detail.status.value === 'loading'"
          role="status"
        >
          {{ t('common.loading') }}
        </p>
        <ErrorNotice
          v-if="detail.status.value === 'error'"
          :code="detail.error.value"
          @retry="detail.reload"
        />
        <div
          v-if="open"
          class="stack"
          aria-live="polite"
        >
          <StatusTag :tone="tone(open.state)">
            {{ t(`resources.request.state.${open.state}`) }}
          </StatusTag>
          <p
            v-if="open.resource_title"
            class="small"
          >
            {{ open.resource_title }}
          </p>
          <p
            v-if="open.category"
            class="small"
          >
            {{ t('violation.receipt', { name: t(`violation.categories.${open.category}.name`) }) }}
          </p>
          <p class="small muted">
            {{ t(`resources.request.stateHint.${open.state}`) }}
          </p>
          <p
            v-if="open.decision_reason"
            class="notice notice-info"
          >
            {{ t('me.decisionReason', { reason: open.decision_reason }) }}
          </p>
          <MutationNotice
            :busy="retrying.busy.value"
            :error="retrying.error.value"
            :uncertain="retrying.uncertain.value"
            @retry="retryOriginal"
          />
          <div class="row">
            <RouterLink
              v-if="open.resource_id"
              class="btn btn-sm btn-ghost"
              :to="`/resources/items/${encodeURIComponent(open.resource_id)}`"
            >
              {{ t('me.viewContent') }}
            </RouterLink>
            <button
              v-if="open.state === 'failed'"
              class="btn btn-sm"
              type="button"
              :disabled="retrying.busy.value || retrying.uncertain.value"
              @click="retry"
            >
              {{ t('me.retryRequest') }}
            </button>
            <button
              v-if="open.can_appeal && open.resource_id && open.task_id && !acceptedRequest(appealKey(open))"
              class="btn btn-sm"
              type="button"
              @click="appealing = !appealing"
            >
              {{ t('me.appeal') }}
            </button>
          </div>
          <RequestForm
            v-if="appealing && open.resource_id && open.task_id"
            :key="open.id"
            :resource-id="open.resource_id"
            :previous-task-id="open.task_id"
            :draft-key="appealKey(open)"
            :allow-new="!!open.can_appeal"
          />
        </div>
      </SideDrawer>
    </div>
  </MeLayout>
</template>

<style scoped>
/* Long states ("decided, waiting to be applied") and dates may wrap inside the text column. */
.request-row .row-meta > * { white-space: normal; }
.request-row .row-meta :deep(.tag) { max-inline-size: 100%; white-space: normal; }
@media (max-width: 600px) { .status-button { min-height: 44px; } }
/* Narrow phones: the action moves to its own line at the logical end, so neither the state nor
   the button runs past the row. */
@media (max-width: 480px) {
  .request-row { flex-wrap: wrap; row-gap: .25rem; }
  .request-row .row-main { flex-basis: 100%; }
  .request-row .row-end { flex-basis: 100%; justify-content: flex-end; }
}
</style>
