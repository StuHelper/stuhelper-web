<script setup lang="ts">
import AuthorLabel from '../../shared/ui/AuthorLabel.vue'
import { coursePath } from '../academic/paths'
import { Download, Eye, Maximize2 } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { useScopedQuery, useTask } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import AsyncState from '../../shared/ui/AsyncState.vue'
import PageHeader from '../../shared/ui/PageHeader.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import { rememberPage } from '../../shared/recent'
import { useErrorText } from '../../shared/ui/messages'
import { feature, useCapabilities } from '../../shared/capabilities'
import { attributeText, localName, maxPreviewBytes, previewKind, resourceFiles, type ResourceFile, typeLabel, useResourcesApi } from './api'
import FavoriteButton from '../favorites/FavoriteButton.vue'
import OwnerActionDialog from './OwnerActionDialog.vue'
import { canRequestTakedown, ownerActions, type OwnerAction } from './ownerActions'
import RequestForm from './RequestForm.vue'
import UnlockPanel from './UnlockPanel.vue'

const props = defineProps<{ id: string }>()
const { t, te, locale } = useI18n()
const route = useRoute()
const router = useRouter()
const format = useFormat()
const errorText = useErrorText()
const api = useResourcesApi()
const capabilities = useCapabilities()
const canWrite = computed(() => capabilities.has(feature.resourcesWrite))
const download = useTask()
const requesting = ref(false)
const entry = useScopedQuery(
  (scope) => queryKeys.resources.detail(scope, props.id),
  (signal) => api.item(props.id, signal),
  { staleTime: staleTimes.detail },
)
// Users see the published version; a pending new version does not replace it until approved.
const version = computed(() => entry.data.value?.current ?? entry.data.value?.proposal)
const entryValue = computed(() => entry.data.value)
const acting = ref<OwnerAction>()

function acted(action: OwnerAction) {
  acting.value = undefined
  if (action === 'delete') void router.replace('/me/resources')
  else void entry.reload()
}

const previewOpen = ref(false)
const previewFullscreen = ref(false)
const accessRevokedError = ref('')
const previewUrl = ref('')
const selectedPreview = ref('')

const currentFiles = computed(() => resourceFiles(entryValue.value?.current))
const currentFile = computed(() => currentFiles.value.find((file) => file.version_id === selectedPreview.value) ?? currentFiles.value[0])
const inlineKind = computed(() => (entryValue.value?.download_allowed ? previewKind(currentFile.value) : undefined))
const canPreview = computed(() => !!inlineKind.value && !!currentFile.value && currentFile.value.size <= maxPreviewBytes)
const previewOversized = computed(() => !!inlineKind.value && !!currentFile.value && currentFile.value.size > maxPreviewBytes)
const preview = useScopedQuery(
  (scope) => [...queryKeys.resources.detail(scope, props.id), 'preview', currentFile.value?.version_id ?? ''],
  async (signal) => {
    const file = currentFile.value
    const kind = inlineKind.value
    if (!file || !kind) return
    const blob = await api.preview(props.id, file.size, signal, currentFiles.value.length > 1 ? file.version_id : undefined)
    if (kind === 'text') return { text: await blob.text() }
    const mime = kind === 'pdf' ? 'application/pdf' : (file.content_type.split(';')[0]?.trim() || 'image/png')
    return { blob: blob.slice(0, blob.size, mime) }
  },
  { immediate: false, staleTime: staleTimes.sensitive },
)
watch(preview.data, (contents, _, cleanup) => {
  const url = contents?.blob ? URL.createObjectURL(contents.blob) : ''
  previewUrl.value = url
  if (url) cleanup(() => URL.revokeObjectURL(url))
})

function clearPreview() {
  preview.clear()
  previewOpen.value = false
  previewFullscreen.value = false
}

watch(() => currentFile.value?.version_id, clearPreview, { flush: 'sync' })
watch(preview.error, (code) => {
  if (code === 'forbidden' || code === 'unauthenticated') {
    clearPreview()
    accessRevokedError.value = code
    entry.clear()
  }
})

watch(() => props.id, () => {
  accessRevokedError.value = ''
  selectedPreview.value = ''
  clearPreview()
  requesting.value = route.query.action === 'withdraw'
}, { immediate: true })
watch(() => route.query.action, (action) => {
  if (action === 'withdraw') requesting.value = true
})

function togglePreview() {
  if (previewOpen.value) {
    clearPreview()
  } else {
    previewOpen.value = true
    void preview.reload()
  }
}

function previewAttachment(file: ResourceFile) {
  selectedPreview.value = file.version_id
  togglePreview()
}

function openFullscreen() {
  previewFullscreen.value = true
}

async function save(file = currentFiles.value[0]) {
  const item = entryValue.value
  if (!item || !file) return
  await download.run(() => api.download(item.id, file.filename, file.size, undefined, currentFiles.value.length > 1 ? file.version_id : undefined))
  // Access was revoked: stop showing protected details.
  if (download.error.value === 'forbidden' || download.error.value === 'unauthenticated') {
    clearPreview()
    entry.clear()
  }
}

watch(version, (value) => {
  if (value?.metadata.title) rememberPage({ path: `/resources/items/${encodeURIComponent(props.id)}`, title: value.metadata.title, kind: 'resource' })
})

function condition(code: string) {
  return te(`academic.requirement.${code}`) ? t(`academic.requirement.${code}`) : t(`resources.access.${code}`)
}
function accessReason(code: string) {
  if (code === 'purchase_unavailable') return t('resources.access.not_purchasable')
  if (code === 'service_unavailable') return t('errors.unavailable')
  if (code === 'permission_denied') return t('errors.forbidden')
  return te(`resources.access.${code}`) ? t(`resources.access.${code}`) : t('resources.detail.accessRequired')
}
</script>

<template>
  <p
    v-if="download.error.value || accessRevokedError"
    class="notice notice-error"
    role="alert"
  >
    {{ errorText(download.error.value || accessRevokedError) }}
  </p>
  <AsyncState
    :status="entry.status.value"
    :error="entry.error.value"
    @retry="entry.reload"
  >
    <div
      v-if="entryValue && version"
      class="stack-lg"
    >
      <!-- Right under the title, one line of facts (category · type · size · state · date · course)
           replaces the eyebrow and the separate status row. Download leads the actions, so it is
           the first full-width button on a phone; preview follows, then the quieter actions. -->
      <PageHeader
        back="/resources"
        :back-label="t('resources.detail.back')"
        :title="version.metadata.title ?? ''"
      >
        <p class="row-meta detail-facts">
          <span>{{ localName(version.category.names ?? {}, locale) }}</span>
          <span v-if="version.file">{{ typeLabel(version.file.content_type) }}</span>
          <span v-if="version.files">{{ t('resources.detail.attachmentCount', { count: format.number(version.files.length) }) }}</span>
          <span v-else-if="version.file">{{ format.bytes(version.file.size) }}</span>
          <span><StatusTag :tone="entryValue.state === 'published' ? 'success' : entryValue.state === 'blocked' ? 'danger' : 'warning'">
            {{ t(`resources.state.${entryValue.state}`) }}
          </StatusTag></span>
          <span>{{ format.date(version.created_at ?? '') }}</span>
          <RouterLink
            v-if="version.metadata.associations.course_id"
            :to="coursePath(version.metadata.associations.course_id ?? '')"
          >
            {{ t('resources.detail.course') }}
          </RouterLink>
        </p>
        <template #actions>
          <button
            v-if="entryValue.download_allowed && currentFiles.length === 1"
            class="btn btn-primary"
            type="button"
            :disabled="download.busy.value"
            @click="void save()"
          >
            <Download aria-hidden="true" />{{ t('resources.detail.download') }}
          </button>
          <button
            v-if="canPreview && currentFiles.length === 1"
            class="btn"
            type="button"
            :aria-expanded="previewOpen"
            @click="togglePreview"
          >
            <Eye aria-hidden="true" />{{ t(previewOpen ? 'resources.detail.hidePreview' : 'resources.detail.preview') }}
          </button>
          <FavoriteButton
            v-if="capabilities.has(feature.favorites)"
            :id="id"
            kind="resource"
            text
          />
          <RouterLink
            v-if="entryValue.owned && canWrite"
            class="btn"
            :to="`/resources/items/${encodeURIComponent(entryValue.id)}/edit`"
          >
            {{ t('resources.edit') }}
          </RouterLink>
          <template v-if="canWrite">
            <button
              v-for="action in ownerActions(entryValue)"
              :key="action"
              class="btn"
              type="button"
              @click="acting = action"
            >
              {{ t(`resources.owner.${action}`) }}
            </button>
          </template>
          <button
            v-if="canWrite && canRequestTakedown(entryValue)"
            class="btn btn-ghost"
            type="button"
            :aria-expanded="requesting"
            @click="requesting = !requesting"
          >
            {{ t(entryValue.owned ? 'resources.detail.requestOwner' : 'resources.detail.complain') }}
          </button>
        </template>
      </PageHeader>

      <p
        v-if="!entryValue.download_allowed"
        class="notice notice-info"
      >
        <span>{{ accessReason(entryValue.unlock_reason || entryValue.access_reason) }}</span>
        <span v-if="entryValue.missing_conditions?.length">
          {{ t('resources.access.missing', { conditions: format.list(entryValue.missing_conditions.map(condition)) }) }}
        </span>
        <span v-if="entryValue.unavailable_conditions?.length">
          {{ t('resources.access.unavailable', { conditions: format.list(entryValue.unavailable_conditions.map(condition)) }) }}
        </span>
      </p>
      <UnlockPanel
        v-if="capabilities.has(feature.unlock) && !entryValue.download_allowed && entryValue.available_methods?.includes('purchase')"
        :resource-id="entryValue.id"
        @unlocked="entry.reload()"
      />
      <section
        v-if="entryValue.owned && entryValue.proposal"
        class="card stack-sm proposal-card"
        :aria-label="t('resources.detail.proposalTitle')"
      >
        <div class="row-between">
          <strong>{{ t('resources.detail.proposalTitle') }}</strong>
          <StatusTag :tone="entryValue.proposal.state === 'published' || entryValue.proposal.state === 'approved' ? 'success' : entryValue.proposal.state === 'rejected' || entryValue.proposal.state === 'blocked' ? 'danger' : 'warning'">
            {{ t(`resources.versionState.${entryValue.proposal.state}`) }}
          </StatusTag>
        </div>
        <p
          v-if="entryValue.operation_state === 'failed' && entryValue.operation_error_code === 'resources_publication_failed'"
          class="notice notice-error"
          role="status"
        >
          {{ t('errors.publication_failed') }}
        </p>
        <p
          v-if="entryValue.current"
          class="small muted"
        >
          {{ t('resources.detail.pendingVersion') }}
        </p>
        <dl class="facts">
          <div>
            <dt>{{ t('resources.editor.title') }}</dt>
            <dd>{{ entryValue.proposal.metadata.title }}</dd>
          </div>
          <div
            v-for="file in resourceFiles(entryValue.proposal)"
            :key="file.version_id"
          >
            <dt>{{ t('resources.detail.proposalFile') }}</dt>
            <dd class="attachment-name">
              {{ file.filename }} · {{ format.bytes(file.size) }} · {{ typeLabel(file.content_type) }}
            </dd>
            <dd
              class="mono"
              :aria-label="t('resources.detail.checksum')"
            >
              {{ file.sha256.slice(0, 16) }}
            </dd>
          </div>
        </dl>
      </section>
      <p
        v-else-if="entryValue.proposal && entryValue.current"
        class="notice notice-warning small"
      >
        {{ t('resources.detail.pendingVersion') }}
      </p>

      <section
        v-if="currentFiles.length > 1"
        class="card stack"
      >
        <h2>{{ t('resources.detail.attachments') }}</h2>
        <ul class="list stack-sm">
          <li
            v-for="file in currentFiles"
            :key="file.version_id"
            class="row-between"
          >
            <span class="attachment-name">{{ file.filename }} · {{ format.bytes(file.size) }}</span>
            <div
              v-if="entryValue.download_allowed"
              class="row"
            >
              <button
                v-if="previewKind(file) && file.size <= maxPreviewBytes"
                class="btn btn-sm"
                type="button"
                :aria-expanded="previewOpen && selectedPreview === file.version_id"
                @click="previewAttachment(file)"
              >
                {{ t(previewOpen && selectedPreview === file.version_id ? 'resources.detail.hidePreview' : 'resources.detail.preview') }}
              </button>
              <button
                class="btn btn-sm"
                type="button"
                :disabled="download.busy.value"
                @click="void save(file)"
              >
                <Download aria-hidden="true" />{{ t('resources.detail.download') }}
              </button>
            </div>
          </li>
        </ul>
      </section>

      <section
        v-if="previewOpen && canPreview"
        class="card stack"
        :aria-label="t('resources.detail.previewTitle')"
      >
        <div class="row-between">
          <h2>{{ t('resources.detail.previewTitle') }}</h2>
          <div class="row">
            <button
              class="btn btn-sm"
              type="button"
              @click="openFullscreen"
            >
              <Maximize2 aria-hidden="true" />{{ t('resources.detail.fullscreenPreview') }}
            </button>
            <button
              class="btn btn-sm btn-ghost"
              type="button"
              @click="togglePreview"
            >
              {{ t('resources.detail.hidePreview') }}
            </button>
          </div>
        </div>
        <p
          v-if="preview.status.value === 'loading'"
          class="subtle"
          role="status"
        >
          {{ t('common.loading') }}
        </p>
        <div
          v-else-if="preview.error.value"
          class="notice notice-error row"
          role="alert"
        >
          <span>{{ errorText(preview.error.value) }}</span>
          <button
            class="btn btn-sm"
            type="button"
            @click="void preview.reload()"
          >
            {{ t('common.retry') }}
          </button>
        </div>
        <iframe
          v-else-if="inlineKind === 'pdf' && previewUrl"
          class="preview-frame"
          :title="version.metadata.title ?? t('resources.detail.previewTitle')"
          :src="previewUrl"
        />
        <img
          v-else-if="inlineKind === 'image' && previewUrl"
          class="preview-image"
          :src="previewUrl"
          :alt="version.metadata.title ?? t('resources.detail.previewTitle')"
        >
        <pre
          v-else-if="preview.data.value?.text !== undefined"
          class="preview-text prewrap"
        >{{ preview.data.value.text || t('resources.detail.emptyPreview') }}</pre>
      </section>

      <div class="layout-aside">
        <section class="card stack">
          <p
            class="prewrap"
            :class="{ muted: !version.metadata.description }"
          >
            {{ version.metadata.description || t('resources.detail.noDescription') }}
          </p>
          <div
            v-if="version.metadata.tags.length"
            class="row"
          >
            <span
              v-for="tag in version.metadata.tags"
              :key="tag"
              class="tag tag-info"
            >{{ tag }}</span>
          </div>
          <dl class="facts">
            <div
              v-for="field in version.category.fields"
              :key="field.key"
            >
              <dt>{{ localName(field.names, locale) }}</dt>
              <dd>{{ attributeText(field, version.metadata.attributes[field.key], locale) || t('common.notProvided') }}</dd>
            </div>
          </dl>
        </section>
        <aside class="card stack">
          <h2>{{ t('resources.detail.about') }}</h2>
          <dl class="facts single">
            <div v-if="version.file">
              <dt>{{ t('resources.detail.file') }}</dt>
              <dd>{{ version.file.filename }} · {{ format.bytes(version.file.size) }}</dd>
            </div>
            <div>
              <dt>{{ t('resources.detail.access') }}</dt>
              <dd>{{ t(`resources.accessLevel.${version.metadata.access ?? 'public'}`) }}</dd>
            </div>
            <div>
              <dt>{{ t('resources.origin.label') }}</dt>
              <dd>{{ t(`resources.origin.kinds.${version.metadata.origin.kind ?? 'unknown'}`) }}</dd>
            </div>
            <div v-if="entry.data.value?.closed_uploader">
              <dt>{{ t('profile.uploader') }}</dt>
              <dd>
                <AuthorLabel
                  :name="entry.data.value.closed_uploader"
                  signed
                />
              </dd>
            </div>
            <div v-if="version.metadata.origin.source">
              <dt>{{ t('resources.origin.source') }}</dt>
              <dd>{{ version.metadata.origin.source }}</dd>
            </div>
            <div v-if="version.metadata.origin.author">
              <dt>{{ t('resources.origin.author') }}</dt>
              <dd>{{ version.metadata.origin.author }}</dd>
            </div>
            <div v-if="version.metadata.origin.license">
              <dt>{{ t('resources.origin.license') }}</dt>
              <dd class="prewrap">
                {{ version.metadata.origin.license }}
              </dd>
            </div>
          </dl>
          <p
            v-if="previewOversized"
            class="subtle"
          >
            {{ t('resources.detail.previewTooLarge', { size: format.bytes(maxPreviewBytes) }) }}
          </p>
        </aside>
      </div>

      <section
        v-if="canWrite && requesting && canRequestTakedown(entryValue)"
        class="card"
      >
        <RequestForm
          :resource-id="entryValue.id"
          :owned="entryValue.owned"
        >
          <template #actions>
            <RouterLink
              class="btn"
              to="/me/requests"
            >
              {{ t('me.requests') }}
            </RouterLink>
          </template>
        </RequestForm>
      </section>

      <OwnerActionDialog
        :resource="entryValue"
        :action="acting"
        @close="acting = undefined"
        @done="acted"
      />
      <SheetDialog
        :open="previewFullscreen"
        :title="version.metadata.title ?? t('resources.detail.previewTitle')"
        wide
        @close="previewFullscreen = false"
      >
        <div class="stack">
          <iframe
            v-if="inlineKind === 'pdf' && previewUrl"
            class="preview-frame fullscreen"
            :title="version.metadata.title ?? t('resources.detail.previewTitle')"
            :src="previewUrl"
          />
          <img
            v-else-if="inlineKind === 'image' && previewUrl"
            class="preview-image fullscreen"
            :src="previewUrl"
            :alt="version.metadata.title ?? t('resources.detail.previewTitle')"
          >
          <pre
            v-else-if="preview.data.value?.text !== undefined"
            class="preview-text fullscreen prewrap"
          >{{ preview.data.value.text || t('resources.detail.emptyPreview') }}</pre>
          <div class="form-actions">
            <button
              class="btn"
              type="button"
              @click="previewFullscreen = false"
            >
              {{ t('common.close') }}
            </button>
          </div>
        </div>
      </SheetDialog>
    </div>
  </AsyncState>
  <section
    v-if="canWrite && !entryValue && ['forbidden', 'not_found'].includes(entry.error.value || download.error.value)"
    class="stack-sm"
  >
    <p class="muted small row">
      {{ t('resources.detail.complainHidden') }}
      <button
        type="button"
        class="btn btn-sm btn-ghost"
        :aria-expanded="requesting"
        @click="requesting = !requesting"
      >
        {{ t('resources.detail.complain') }}
      </button>
    </p>
    <RequestForm
      v-if="requesting"
      :resource-id="id"
    />
  </section>
</template>

<style scoped>
.attachment-name { overflow-wrap: anywhere; }
.single { grid-template-columns: 1fr; }
.detail-facts { gap: .25rem 0; font-size: .875rem; }
.detail-facts :deep(.tag) { vertical-align: 1px; }
/* Phones: the actions wrap in pairs below the facts; download takes the first, wider place. */
@media (max-width: 640px) {
  :deep(.page-actions) { gap: .5rem; }
  :deep(.page-actions > .btn), :deep(.page-actions > a.btn) { flex: 1 1 auto; min-height: 44px; }
}
.preview-frame { width: 100%; height: min(72dvh, 42rem); border: .5px solid var(--separator); border-radius: var(--radius); background: var(--fill); }
.preview-frame.fullscreen { height: min(78dvh, 52rem); }
.preview-image { display: block; max-width: 100%; max-height: 70dvh; margin-inline: auto; border-radius: var(--radius); object-fit: contain; }
.preview-image.fullscreen { max-height: 78dvh; }
.preview-text { max-height: 32rem; margin: 0; padding: 1rem; overflow: auto; border-radius: var(--radius); background: var(--fill); font-family: var(--mono); font-size: .875rem; line-height: 1.55; }
.preview-text.fullscreen { max-height: 75dvh; }
</style>
