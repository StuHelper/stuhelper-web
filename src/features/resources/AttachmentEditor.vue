<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import { useErrorText } from '../../shared/ui/messages'
import { typeLabel, type Capabilities } from './api'
import type { useResourceAttachments } from './resourceAttachments'
import type { useResourceDraft } from './resourceDraft'

const props = defineProps<{
  uploads: ReturnType<typeof useResourceAttachments>
  draft: ReturnType<typeof useResourceDraft>
  capabilities: Capabilities
}>()
const { t } = useI18n()
const { entry, metadata, consent, dirty, setup } = props.draft
const {
  attaching, queued, removals, uploadState, uploadError, failedFile, uploadBusy, uploadedBytes,
  uploadTotalBytes, cancelling, reused, profile, attachmentMode, attachmentLimit, intakeReason,
  intakeRefresh, attachedFiles, proposedCount, hasFileChanges, targetChanged,
  resubmitFiles, fileDisabled, canSend, pickFiles, toggleRemoval, sendFile, retryAttach, cancelUpload,
} = props.uploads
const format = useFormat()
const errorText = useErrorText()
const replacementInput = ref<HTMLInputElement>()
let replacementTarget: string | undefined
const dragging = ref(false)
const attachmentLimitText = computed(() => t('resources.editor.attachmentLimit', { count: format.value.number(attachmentLimit.value) }))
const canPick = computed(() => !fileDisabled.value && (!attachmentMode.value || proposedCount.value < attachmentLimit.value))
function dragEnter() {
  if (canPick.value) dragging.value = true
}
function chooseFile(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return
  pickFiles(Array.from(event.target.files ?? []))
  event.target.value = ''
}

function replaceFile(id: string) {
  replacementTarget = id
  replacementInput.value?.click()
}

function chooseReplacement(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return
  const chosen = event.target.files?.[0]
  if (chosen && replacementTarget) pickFiles([chosen], replacementTarget)
  event.target.value = ''
  replacementTarget = undefined
}

function dropFile(event: DragEvent) {
  dragging.value = false
  pickFiles(Array.from(event.dataTransfer?.files ?? []))
}

function uploadMessage(state: string) {
  return ['created', 'uploading', 'verifying', 'awaiting_approval', 'approved', 'ready', 'cancelled', 'expired', 'rejected', 'attached'].includes(state) ? t(`resources.editor.uploadState.${state}`) : t('resources.editor.uploadState.processing')
}
</script>

<template>
  <section
    class="card stack"
  >
    <h2>{{ t('resources.editor.step2') }}</h2>
    <p class="small muted">
      {{ t('resources.editor.limits', { size: format.bytes(capabilities.max_file_size), types: format.list(capabilities.allowed_types.map(typeLabel)) }) }}
    </p>
    <p
      v-if="!profile"
      class="notice notice-warning small"
    >
      {{ t('resources.editor.noProfile') }}
    </p>
    <ul
      v-if="attachedFiles.length"
      class="list stack-sm"
    >
      <li
        v-for="attachment in attachedFiles"
        :key="attachment.version_id"
        class="row-between attachment-row"
      >
        <span :class="{ 'removed-attachment': removals.includes(attachment.version_id) }">
          {{ attachment.filename }} · {{ format.bytes(attachment.size) }}
        </span>
        <div
          v-if="attachmentMode"
          class="row"
        >
          <button
            class="btn btn-sm"
            type="button"
            :aria-label="t('resources.editor.replaceNamedAttachment', { name: attachment.filename })"
            :disabled="fileDisabled || removals.includes(attachment.version_id) || queued.some((item) => item.replaces === attachment.version_id)"
            @click="replaceFile(attachment.version_id)"
          >
            {{ t('resources.editor.replaceAttachment') }}
          </button>
          <button
            class="btn btn-sm btn-ghost"
            type="button"
            :aria-label="t('resources.editor.removeNamedAttachment', { name: attachment.filename })"
            :disabled="fileDisabled || queued.some((item) => item.replaces === attachment.version_id) || (!removals.includes(attachment.version_id) && proposedCount <= 1)"
            @click="toggleRemoval(attachment.version_id)"
          >
            {{ t(removals.includes(attachment.version_id) ? 'resources.editor.keepAttachment' : 'resources.editor.removeAttachment') }}
          </button>
        </div>
      </li>
    </ul>
    <input
      v-if="attachmentMode && attachedFiles.length"
      ref="replacementInput"
      type="file"
      :accept="capabilities.allowed_types.join(',')"
      hidden
      @change="chooseReplacement"
    >
    <label
      class="field app-file dropzone"
      :data-dragging="dragging || undefined"
      @dragenter.prevent="dragEnter"
      @dragover.prevent="dragEnter"
      @dragleave.prevent="dragging = false"
      @drop.prevent="dropFile"
    >
      <span class="field-label">{{ t('resources.editor.chooseFile') }}</span>
      <input
        class="app-file-input"
        :aria-label="t('resources.editor.chooseFile')"
        type="file"
        :multiple="attachmentMode"
        :accept="capabilities.allowed_types.join(',')"
        :disabled="!canPick"
        @change="chooseFile"
      >
      <span class="app-file-row"><span class="btn btn-sm">{{ t(attachmentMode ? 'resources.editor.addAttachments' : 'resources.editor.browseFile') }}</span><span class="subtle truncate">{{ queued.length === 1 ? queued[0]?.file.name : attachmentMode ? attachmentLimitText : t('resources.editor.dropOrBrowse') }}</span></span>
    </label>
    <ul
      v-if="queued.length > 1"
      class="list stack-sm"
    >
      <li
        v-for="item in queued"
        :key="item.id"
        class="attachment-row"
      >
        {{ item.file.name }}
      </li>
    </ul>
    <div
      v-if="uploadBusy && uploadTotalBytes > 0"
      class="stack-sm"
      role="status"
    >
      <progress
        class="upload-progress"
        :value="uploadedBytes"
        :max="uploadTotalBytes"
      />
      <span class="subtle">{{ t('resources.editor.uploadProgress', { loaded: format.bytes(uploadedBytes), total: format.bytes(uploadTotalBytes), percent: format.percent(uploadedBytes / uploadTotalBytes) }) }}</span>
    </div>
    <p
      v-if="dirty || !entry"
      class="field-hint"
    >
      {{ t('resources.editor.saveFirst') }}
    </p>
    <p
      v-else-if="metadata.origin.kind === 'original' && !consent"
      class="field-hint"
    >
      {{ t('resources.editor.attachmentConsent') }}
    </p>
    <p
      v-if="targetChanged"
      class="notice notice-warning"
      role="status"
    >
      {{ t('resources.editor.attachmentTargetChanged') }}
    </p>
    <p
      v-else-if="resubmitFiles && hasFileChanges"
      class="field-hint"
    >
      {{ t('resources.editor.attachmentResubmitHint') }}
    </p>
    <p
      v-if="uploadState"
      class="small"
      role="status"
    >
      {{ uploadMessage(uploadState) }}
    </p>
    <p
      v-if="reused"
      class="small notice notice-info"
    >
      {{ t('resources.editor.reused') }}
    </p>
    <p
      v-if="intakeReason && !uploadError"
      class="notice notice-warning"
      role="status"
    >
      {{ errorText(intakeReason) }}
      <button
        class="btn btn-sm"
        type="button"
        @click="intakeRefresh++"
      >
        {{ t('common.refresh') }}
      </button>
    </p>
    <p
      v-if="uploadError"
      class="notice notice-error small"
      role="alert"
    >
      <span
        v-if="failedFile && queued.length > 1"
        class="attachment-row"
      >{{ failedFile }}<br></span>
      {{ uploadError === 'too_many_attachments' ? attachmentLimitText : uploadError === 'reuse_pending' ? t('resources.editor.reusePending') : uploadError === 'cancel_pending' ? t('resources.editor.cancelPending') : errorText(uploadError) }}
    </p>
    <MutationNotice
      :busy="attaching.busy.value"
      :error="attaching.error.value"
      :uncertain="attaching.uncertain.value"
      @retry="retryAttach"
    />
    <div class="row">
      <button
        class="btn btn-primary"
        type="button"
        :disabled="!canSend"
        @click="sendFile"
      >
        {{ t(resubmitFiles ? 'resources.editor.replaceAndResubmit' : uploadError || (hasFileChanges && uploadState) ? 'common.retry' : attachmentMode ? 'resources.editor.saveAttachments' : 'resources.editor.send') }}
      </button>
      <button
        v-if="attaching.error.value === 'conflict'"
        class="btn"
        type="button"
        @click="setup.reload"
      >
        {{ t('common.refresh') }}
      </button>
      <button
        v-if="hasFileChanges"
        class="btn"
        type="button"
        :disabled="cancelling || attaching.busy.value || attaching.uncertain.value"
        @click="cancelUpload"
      >
        {{ t(attachmentMode ? 'resources.editor.discardAttachmentChanges' : 'resources.editor.cancelUpload') }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.attachment-row { overflow-wrap: anywhere; }
.removed-attachment { text-decoration: line-through; }
.dropzone[data-dragging] .app-file-row { outline: 2px dashed var(--accent); background: var(--accent-soft); }
.upload-progress { width: 100%; height: .5rem; accent-color: var(--accent-fill); }
</style>
