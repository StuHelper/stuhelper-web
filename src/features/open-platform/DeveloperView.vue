<script setup lang="ts">
import { Copy, Plus } from 'lucide-vue-next'
import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorCode } from '../../shared/api/errors'
import { useFormat } from '../../app/i18n'
import { createRequestScope } from '../../shared/composables/requestScope'
import { useMutation, useRequestScope, useScopedInfiniteQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import ConfirmDialog from '../../shared/ui/ConfirmDialog.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import PagedState from '../../shared/ui/PagedState.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import { toast } from '../../shared/ui/toast'
import { useErrorText } from '../../shared/ui/messages'
import MeLayout from '../account/MeLayout.vue'
import ApplicationEditor from './ApplicationEditor.vue'
import { usePlatformApi, type Application, type Credential, type Notice } from './api'

const editor = ref<InstanceType<typeof ApplicationEditor>>()

// Applications the signed-in developer submitted. An application grants nothing until an
// administrator approves its scopes, and each user still consents scope by scope.
const { t } = useI18n()
const format = useFormat()
const errorText = useErrorText()
const api = usePlatformApi()
const apps = useScopedInfiniteQuery<Application>(
  (scope) => queryKeys.openPlatform.apps(scope),
  (after, signal) => api.apps(after, signal),
  { staleTime: staleTimes.feed },
)
const stateTone = (state: Application['state']) => (state === 'active' ? 'success' : state === 'changes_requested' ? 'warning' : state === 'suspended' ? 'danger' : 'info')
const canResubmit = (app: Application) => !app.archived_at && (app.state === 'pending' || app.state === 'changes_requested')
function replace(app: Application) {
  const exists = apps.items.value.some((item) => item.id === app.id)
  apps.items.value = exists ? apps.items.value.map((item) => (item.id === app.id ? app : item)) : [app, ...apps.items.value]
}
async function copy(text: string, message: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast(message)
  } catch {
    toast(t('platform.developer.copyFailed'))
  }
}

// Credential rotation: the secret appears once. Losing it means rotating again.
const rotating = shallowRef<Application>()
const rotation = useMutation()
const secret = shallowRef<Credential>()
const secretCopied = ref(false)
const confirmingSecretClose = ref(false)
async function copySecret() {
  if (!secret.value?.client_secret) return
  try {
    await navigator.clipboard.writeText(secret.value.client_secret)
    secretCopied.value = true
    confirmingSecretClose.value = false
    toast(t('platform.developer.secretCopied'))
  } catch {
    toast(t('platform.developer.copyFailed'))
  }
}
function dismissSecret() {
  secretCopied.value = false
  confirmingSecretClose.value = false
  secret.value = undefined
}
function requestCloseSecret() {
  if (secretCopied.value || confirmingSecretClose.value) {
    dismissSecret()
    return
  }
  confirmingSecretClose.value = true
}
async function rotate() {
  const app = rotating.value
  if (!app) return
  const result = await rotation.run(`credential:${app.id}:${app.credential_revision}`, app.credential_revision, (revision, key) => api.rotate(app.id, revision, key))
  if (result) rotated(app, result)
}
async function retryRotation() {
  const app = rotating.value
  const result = await rotation.retry()
  if (app && result) rotated(app, result as Credential)
}
function rotated(app: Application, credential: Credential) {
  rotating.value = undefined
  replace({ ...app, credential_revision: credential.revision })
  // A replayed request no longer carries the secret; the developer must rotate again to see one.
  if (credential.retrievable && credential.client_secret) {
    secretCopied.value = false
    confirmingSecretClose.value = false
    secret.value = credential
  } else toast(t('platform.developer.secretNotRetrievable'))
}

// Withdrawal notices tell the application to stop using data. The developer records
// what the application did; that statement is kept separately from the read time.
const noticesFor = shallowRef<Application>()
const notices = useScopedInfiniteQuery<Notice>(
  (scope) => [...queryKeys.scopePrefix(scope), 'open-platform', 'notices', noticesFor.value?.id ?? ''],
  (after, signal) => api.notices(noticesFor.value!.id, after, signal),
  { immediate: false, staleTime: staleTimes.realtime },
)
const pendingNotices = ref<Record<string, boolean>>({})
const pendingRequests = new Map<string, ReturnType<typeof createRequestScope>>()
const pendingQueue = useRequestScope()
async function checkPending(id: string) {
  const request = pendingRequests.get(id) ?? createRequestScope()
  pendingRequests.set(id, request)
  const signal = request.start()
  try {
    const pending = await api.hasPendingNotices(id, signal)
    if (!signal.aborted) pendingNotices.value[id] = pending
  } catch (failure) {
    if (!signal.aborted) toast(errorText(errorCode(failure)))
  } finally {
    if (!signal.aborted) pendingRequests.delete(id)
  }
}
watch(() => apps.items.value, async (list) => {
  const signal = pendingQueue.start()
  for (const app of list) {
    if (signal.aborted) return
    if (pendingNotices.value[app.id] === undefined && !pendingRequests.has(app.id)) await checkPending(app.id)
  }
})
onScopeDispose(() => pendingRequests.forEach(request => request.cancel()))
function openNotices(app: Application) {
  noticesFor.value = app
  void notices.reload()
  void checkPending(app.id)
}
const answering = shallowRef<Notice>()
const answer = reactive({ status: 'deleted' as NonNullable<Notice['acknowledgement']>, note: '' })
const ack = useMutation()
const noteRequired = computed(() => answer.status === 'retention_exception')
const noticeStatuses = {
  unanswered: ['received', 'deleted', 'retention_exception'],
  received: ['deleted', 'retention_exception'],
  retention_exception: ['deleted'],
  deleted: [],
} as const
const nextStatuses = (notice: Notice) => noticeStatuses[notice.acknowledgement ?? 'unanswered']
const awaitingResult = (notice: Notice) => !notice.acknowledgement || notice.acknowledgement === 'received'
function startAnswer(notice: Notice) {
  answering.value = notice
  answer.status = 'deleted'
  answer.note = ''
  ack.dismiss()
}
async function sendAnswer() {
  const app = noticesFor.value
  const notice = answering.value
  if (!app || !notice || (noteRequired.value && !answer.note.trim())) return
  const result = await ack.run(`ack:${notice.id}`, { status: answer.status, note: answer.note.trim() }, (body, key) => api.acknowledge(app.id, notice.id, body, key))
  if (result) answered(result)
}
async function retryAnswer() {
  const result = await ack.retry()
  if (result) answered(result as Notice)
}
function answered(notice: Notice) {
  notices.items.value = notices.items.value.map((item) => (item.id === notice.id ? notice : item))
  answering.value = undefined
  void checkPending(notice.app_id)
  toast(t('platform.developer.notices.recorded'))
}
</script>

<template>
  <MeLayout
    :title="t('platform.developer.title')"
    :description="t('platform.developer.description')"
  >
    <template #actions>
      <button
        class="btn btn-sm btn-primary"
        type="button"
        @click="editor?.edit()"
      >
        <Plus aria-hidden="true" />{{ t('platform.developer.create') }}
      </button>
    </template>
    <PagedState
      :status="apps.status.value"
      :error="apps.error.value"
      :count="apps.items.value.length"
      :next="apps.next.value"
      :appending="apps.appending.value"
      :empty-text="t('platform.developer.empty')"
      @retry="apps.reload"
      @more="apps.loadMore"
    >
      <ul class="list">
        <li
          v-for="app in apps.items.value"
          :key="app.id"
          class="card stack"
        >
          <div class="row-between">
            <h2 class="d-title">
              {{ app.name }}
            </h2>
            <StatusTag :tone="app.archived_at ? 'info' : stateTone(app.state)">
              {{ t(`platform.developer.state.${app.archived_at ? 'archived' : app.state}`) }}
            </StatusTag>
          </div>
          <p
            v-if="app.note"
            class="notice small"
            :class="app.state === 'changes_requested' ? 'notice-warning' : 'notice-info'"
          >
            {{ t('platform.developer.note', { note: app.note }) }}
          </p>
          <p
            v-if="app.state === 'suspended' && !app.archived_at"
            class="muted small"
          >
            {{ t('platform.developer.suspendedRecovery') }}
          </p>
          <dl class="facts">
            <div>
              <dt>{{ t('platform.developer.clientId') }}</dt>
              <dd class="row">
                <code>{{ app.id }}</code>
                <button
                  class="btn btn-icon copy"
                  type="button"
                  :aria-label="t('platform.developer.copyClientId', { name: app.name })"
                  @click="copy(app.id, t('platform.developer.clientIdCopied'))"
                >
                  <Copy aria-hidden="true" />
                </button>
              </dd>
            </div>
            <div>
              <dt>{{ t('platform.developer.clientType') }}</dt>
              <dd>{{ t(`platform.developer.clientTypes.${app.client_type}.title`) }}</dd>
            </div>
            <div>
              <dt>{{ t('platform.developer.redirects') }}</dt>
              <dd class="small break">
                <span
                  v-for="uri in app.redirect_uris"
                  :key="uri"
                  class="block"
                >{{ uri }}</span>
              </dd>
            </div>
            <div v-if="app.state === 'active'">
              <dt>{{ t('platform.developer.policy') }}</dt>
              <dd class="small">
                {{ t('platform.developer.policyValue', { grant: format.number(Math.round(app.policy.grant_seconds / 86400)), token: format.number(Math.round(app.policy.token_seconds / 60)), quota: format.number(app.policy.daily_quota) }) }}
              </dd>
            </div>
          </dl>
          <div class="stack-sm">
            <span class="field-label">{{ t('platform.developer.scopes') }}</span>
            <ul class="row">
              <li
                v-for="scope in app.requested_scopes"
                :key="scope"
                class="tag"
                :class="{ 'tag-success': app.approved_scopes.includes(scope) }"
              >
                {{ t(`platform.scopes.${scope}.title`) }} · {{ t(app.approved_scopes.includes(scope) ? 'platform.developer.approved' : 'platform.developer.notApproved') }}
              </li>
            </ul>
          </div>
          <div class="row">
            <button
              v-if="canResubmit(app)"
              class="btn btn-sm"
              type="button"
              @click="editor?.edit(app)"
            >
              {{ t('platform.developer.resubmit') }}
            </button>
            <button
              v-if="app.client_type === 'confidential'"
              class="btn btn-sm"
              type="button"
              @click="rotating = app"
            >
              {{ t(app.credential_revision ? 'platform.developer.rotate' : 'platform.developer.issue') }}
            </button>
            <button
              class="btn btn-sm btn-ghost"
              type="button"
              @click="openNotices(app)"
            >
              {{ t('platform.developer.notices.open') }}
            </button>
            <StatusTag
              v-if="pendingNotices[app.id]"
              tone="warning"
            >
              {{ t('platform.developer.notices.pendingBadge') }}
            </StatusTag>
          </div>
        </li>
      </ul>
    </PagedState>

    <ApplicationEditor
      ref="editor"
      @saved="replace"
    />

    <ConfirmDialog
      :open="!!rotating"
      :title="t(rotating?.credential_revision ? 'platform.developer.rotate' : 'platform.developer.issue')"
      :message="rotation.uncertain.value ? t('common.uncertain') : rotation.error.value ? errorText(rotation.error.value) : t(rotating?.credential_revision ? 'platform.developer.rotateConfirm' : 'platform.developer.issueConfirm')"
      :confirm-label="rotation.uncertain.value ? t('common.retryOriginal') : t(rotating?.credential_revision ? 'platform.developer.rotate' : 'platform.developer.issue')"
      :busy="rotation.busy.value"
      @confirm="rotation.uncertain.value ? retryRotation() : rotate()"
      @cancel="!rotation.busy.value && !rotation.uncertain.value && (rotating = undefined)"
    />
    <SheetDialog
      :open="!!secret"
      :title="t('platform.developer.secretTitle')"
      :description="t('platform.developer.secretHint')"
      @close="requestCloseSecret"
    >
      <div
        v-if="secret"
        class="stack"
      >
        <code class="secret">{{ secret.client_secret }}</code>
        <p
          v-if="confirmingSecretClose"
          class="notice notice-warning small"
          role="alert"
        >
          {{ t('platform.developer.secretCloseConfirm') }}
        </p>
        <div class="form-actions">
          <button
            class="btn btn-primary"
            type="button"
            @click="void copySecret()"
          >
            <Copy aria-hidden="true" />{{ t('platform.developer.copySecret') }}
          </button>
          <button
            class="btn"
            type="button"
            @click="dismissSecret"
          >
            {{ t('platform.developer.secretSaved') }}
          </button>
        </div>
      </div>
    </SheetDialog>

    <SheetDialog
      :open="!!noticesFor"
      :title="t('platform.developer.notices.title', { name: noticesFor?.name ?? '' })"
      :description="t('platform.developer.notices.hint')"
      wide
      @close="!ack.busy.value && !ack.uncertain.value && (noticesFor = undefined, answering = undefined)"
    >
      <PagedState
        :status="notices.status.value"
        :error="notices.error.value"
        :count="notices.items.value.length"
        :next="notices.next.value"
        :appending="notices.appending.value"
        :empty-text="t('platform.developer.notices.empty')"
        @retry="notices.reload"
        @more="notices.loadMore"
      >
        <ul class="list">
          <li
            v-for="notice in notices.items.value"
            :key="notice.id"
            class="card stack-sm"
          >
            <div class="row-between">
              <b>{{ t(`platform.developer.notices.reason.${notice.reason}`) }}</b>
              <StatusTag :tone="awaitingResult(notice) ? 'warning' : 'success'">
                {{ notice.acknowledgement ? t(`platform.developer.notices.status.${notice.acknowledgement}`) : t('platform.developer.notices.unanswered') }}
              </StatusTag>
            </div>
            <p class="subtle">
              {{ t('platform.developer.notices.meta', { user: notice.subject, time: format.dateTime(notice.created_at) }) }}
            </p>
            <ul class="row">
              <li
                v-for="scope in notice.scopes"
                :key="scope"
                class="tag"
              >
                {{ t(`platform.scopes.${scope}.title`) }}
              </li>
            </ul>
            <p
              v-if="notice.note"
              class="small muted"
            >
              {{ t('platform.developer.note', { note: notice.note }) }}
            </p>
            <button
              v-if="nextStatuses(notice).length && answering?.id !== notice.id"
              class="btn btn-sm"
              type="button"
              :disabled="ack.busy.value || ack.uncertain.value"
              @click="startAnswer(notice)"
            >
              {{ t('platform.developer.notices.answer') }}
            </button>
            <form
              v-if="answering?.id === notice.id"
              class="stack-sm"
              novalidate
              @submit.prevent="sendAnswer"
            >
              <fieldset
                class="stack-sm"
                :disabled="ack.busy.value || ack.uncertain.value"
              >
                <legend class="field-label">
                  {{ t('platform.developer.notices.result') }}
                </legend>
                <label
                  v-for="status in nextStatuses(notice)"
                  :key="status"
                  class="check"
                >
                  <input
                    v-model="answer.status"
                    name="notice-status"
                    type="radio"
                    :value="status"
                  >
                  <span>{{ t(`platform.developer.notices.status.${status}`) }}</span>
                </label>
                <label class="field">
                  <span class="field-label">{{ t(noteRequired ? 'platform.developer.notices.retentionReason' : 'platform.developer.notices.noteOptional') }}</span>
                  <textarea
                    v-model="answer.note"
                    class="textarea"
                    rows="2"
                    maxlength="1000"
                  />
                </label>
              </fieldset>
              <MutationNotice
                :busy="ack.busy.value"
                :error="ack.error.value"
                :uncertain="ack.uncertain.value"
                @retry="retryAnswer"
              />
              <div class="row">
                <button
                  class="btn btn-sm btn-primary"
                  type="submit"
                  :disabled="(noteRequired && !answer.note.trim()) || ack.busy.value || ack.uncertain.value"
                >
                  {{ t('platform.developer.notices.send') }}
                </button>
                <button
                  class="btn btn-sm"
                  type="button"
                  :disabled="ack.busy.value || ack.uncertain.value"
                  @click="answering = undefined"
                >
                  {{ t('common.cancel') }}
                </button>
              </div>
            </form>
          </li>
        </ul>
      </PagedState>
    </SheetDialog>
  </MeLayout>
</template>

<style scoped>
code { font-family: var(--mono); font-size: .875rem; overflow-wrap: anywhere; }
.copy { width: 28px; min-height: 28px; background: transparent; color: var(--label-3); }
.copy svg { width: 14px; height: 14px; }
.break { overflow-wrap: anywhere; }
.block { display: block; }
.check { display: flex; align-items: flex-start; gap: .5rem; }
.check input { margin-block-start: .25rem; }
.secret { display: block; padding: .75rem 1rem; border-radius: var(--radius); background: var(--fill); user-select: all; }
</style>
