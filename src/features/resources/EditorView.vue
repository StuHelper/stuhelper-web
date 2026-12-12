<script setup lang="ts">
import AppSelect from '../../shared/ui/AppSelect.vue'
import { computed, onMounted, ref, shallowReactive, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { ApiError, errorCode, isUncertain, normalizeCode } from '../../shared/api/errors'
import { useResourceDraft } from './resourceDraft'
import { useMutation } from '../../shared/composables/async'
import { useLeaveGuard } from '../../shared/composables/leave'
import AsyncState from '../../shared/ui/AsyncState.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import PageHeader from '../../shared/ui/PageHeader.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import { useErrorText } from '../../shared/ui/messages'
import { readyStates, finishedStates, type MediaVersion, localName, resourceFiles, typeLabel, Upload, useResourcesApi, type Resource } from './api'
import CourseAssociations from './CourseAssociations.vue'
import FieldInput from './FieldInput.vue'
import TagInput from '../../shared/ui/TagInput.vue'

/**
 * Create or correct a resource in three steps: save the description, transfer
 * the file, submit for review. Each step reports its own result; a published
 * version stays available while a correction or new file waits for review.
 */
const props = withDefaults(defineProps<{ id?: string }>(), { id: undefined })
const { t, locale } = useI18n()
const format = useFormat()
const errorText = useErrorText()
const api = useResourcesApi()
const {
  entry, metadata, tags, tagsInvalid, consent, dirty, saving, setup, capabilities,
  category, courseMissing, changeCategory, applyEnrollment, save, retrySave,
} = useResourceDraft(props, api)
const attaching = useMutation()
const submitting = useMutation()
interface QueuedFile {
  id: string
  file: File
  replaces?: string
  transfer?: Upload
  version?: MediaVersion
}
const queued = shallowRef<QueuedFile[]>([])
const removals = ref<string[]>([])
const replacementInput = ref<HTMLInputElement>()
let replacementTarget: string | undefined
const uploadState = ref('')
const uploadError = ref('')
const failedFile = ref('')
const uploadBusy = ref(false)
const uploadedBytes = ref(0)
const uploadTotalBytes = ref(0)
const dragging = ref(false)
const cancelling = ref(false)
const reused = ref(false)
const submitted = ref(false)
let uploadAttempt = 0

const profile = computed(() => capabilities.value?.upload_profiles.find((item) => item.school_id === metadata.value.associations.school_id && item.access === metadata.value.access))
const attachmentMode = computed(() => capabilities.value?.max_resource_files !== undefined)
const attachmentLimit = computed(() => capabilities.value?.max_resource_files ?? 1)
const attachmentLimitText = computed(() => t('resources.editor.attachmentLimit', { count: format.value.number(attachmentLimit.value) }))
const intakeReason = ref('')
const intakeLoading = ref(false)
const intakeRefresh = ref(0)
watch([queued, profile, intakeRefresh], async ([files, purpose], _, onCleanup) => {
  intakeReason.value = ''
  intakeLoading.value = false
  const sizes = [...new Set(files.filter((item) => item.transfer?.purpose !== purpose?.purpose && item.file.size > 0).map((item) => item.file.size))]
  if (!sizes.length || !purpose) return
  intakeLoading.value = true
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  try {
    const results = await Promise.all(sizes.map((size) => api.checkIntake(purpose.purpose, size, controller.signal)))
    const paused = results.find((value) => value.mode === 'paused')
    if (!controller.signal.aborted && paused) intakeReason.value = paused.reason ?? 'storage_status_unknown'
  } catch {
    if (!controller.signal.aborted) intakeReason.value = 'storage_status_unknown'
  } finally {
    if (!controller.signal.aborted) intakeLoading.value = false
  }
})
const proposal = computed(() => entry.value?.proposal)
const attachedFiles = computed(() => resourceFiles(proposal.value ?? entry.value?.current))
const keptFiles = computed(() => attachedFiles.value.filter((item) => !removals.value.includes(item.version_id)))
const proposedCount = computed(() => keptFiles.value.length + queued.value.filter((item) => !item.replaces).length)
const hasFileChanges = computed(() => !!queued.value.length || !!removals.value.length)
const targetChanged = computed(() => queued.value.some((item) => item.replaces && !keptFiles.value.some((file) => file.version_id === item.replaces)))
const resubmitFiles = computed(() => attachmentMode.value && ['pending', 'preparing'].includes(proposal.value?.state ?? ''))
const step = computed(() => !entry.value || dirty.value || (!attachmentMode.value && !proposal.value) ? 1 : proposal.value?.file ? 3 : 2)
// 一次只显示当前步骤。上传完成后文件状态仍和提交审核一起显示。已完成的步骤可以点回去修改。
const viewStep = ref(step.value)
watch(step, (value) => { viewStep.value = value })

// 课程必选：能浏览目录时，资料必须关联一门课程才能保存。
const fileDisabled = computed(() => !entry.value?.owned || entry.value.state === 'blocked' || dirty.value || anyBusy.value || anyUncertain.value ||
  !profile.value || (metadata.value.origin.kind === 'original' && !consent.value) || (!attachmentMode.value && proposal.value?.state !== 'draft'))
const canSubmit = computed(() => !!proposal.value?.file && proposal.value.state === 'draft' && !dirty.value && !hasFileChanges.value)
const anyBusy = computed(() => saving.busy.value || attaching.busy.value || submitting.busy.value || uploadBusy.value || cancelling.value)
const anyUncertain = computed(() => saving.uncertain.value || attaching.uncertain.value || submitting.uncertain.value)

useLeaveGuard(() => (anyUncertain.value ? t('common.leaveUncertain') : dirty.value || anyBusy.value || hasFileChanges.value ? t('common.leaveUnsaved') : ''))
onMounted(() => {
  void setup.reload()
})

function pickFiles(chosen: File[], replaces?: string) {
  if (fileDisabled.value || !chosen.length) return
  attaching.dismiss()
  uploadState.value = ''
  uploadError.value = ''
  failedFile.value = ''
  uploadedBytes.value = 0
  uploadTotalBytes.value = 0
  reused.value = false
  const toUpload = chosen.map((file) => shallowReactive<QueuedFile>({ id: crypto.randomUUID(), file, replaces }))
  if (!attachmentMode.value) {
    toUpload[0]!.replaces = keptFiles.value[0]?.version_id
    queued.value = toUpload.slice(0, 1)
    return
  }
  const count = replaces ? proposedCount.value : proposedCount.value + toUpload.length
  if (count > attachmentLimit.value) {
    uploadError.value = 'too_many_attachments'
    return
  }
  queued.value = [...queued.value, ...toUpload]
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

function toggleRemoval(id: string) {
  attaching.dismiss()
  removals.value = removals.value.includes(id) ? removals.value.filter((value) => value !== id) : [...removals.value, id]
}

function dropFile(event: DragEvent) {
  dragging.value = false
  pickFiles(Array.from(event.dataTransfer?.files ?? []))
}

async function sendFile() {
  const limits = capabilities.value
  const purpose = profile.value?.purpose
  const current = entry.value
  if (!limits || !purpose || !current || fileDisabled.value || !hasFileChanges.value || targetChanged.value ||
      proposedCount.value < 1 || proposedCount.value > attachmentLimit.value || intakeLoading.value || intakeReason.value) return
  uploadError.value = ''
  failedFile.value = ''
  for (const { file } of queued.value) {
    if (!file.size) uploadError.value = 'empty_file'
    else if (file.size > limits.max_file_size) uploadError.value = 'upload_too_large'
    else if (!limits.allowed_types.includes(file.type || 'application/octet-stream')) uploadError.value = 'type_not_allowed'
    if (uploadError.value) {
      failedFile.value = file.name
      return
    }
  }
  const attempt = ++uploadAttempt
  uploadBusy.value = true
  uploadedBytes.value = 0
  uploadTotalBytes.value = queued.value.reduce((total, item) => total + item.file.size, 0)
  try {
    let completedBytes = 0
    for (const item of queued.value) {
      if (!item.transfer || item.transfer.purpose !== purpose) {
        item.transfer = new Upload(api, item.file, purpose)
        item.version = undefined
      }
      // Recheck the same upload receipt on retry, including already stored files.
      try {
        uploadState.value = ''
        const version = await item.transfer.run((loaded) => {
          uploadedBytes.value = completedBytes + loaded
        })
        if (attempt !== uploadAttempt) return
        item.version = version
        uploadState.value = version.state
        uploadError.value = version.error_code ? normalizeCode(version.error_code) : ''
        reused.value ||= version.reused === true
        if (!readyStates.includes(version.state)) {
          failedFile.value = item.file.name
          if (finishedStates.includes(version.state)) item.transfer = undefined
          return
        }
        completedBytes += item.file.size
        uploadedBytes.value = completedBytes
      } catch (failure) {
        if (attempt !== uploadAttempt || errorCode(failure) === 'cancelled') return
        failedFile.value = item.file.name
        uploadError.value = errorCode(failure)
        if (!isUncertain(failure) && uploadError.value !== 'reuse_pending') item.transfer = undefined
        return
      }
    }
    await saveAttachments(current)
  } finally {
    uploadBusy.value = false
  }
}

async function saveAttachments(current: Resource) {
  const nextFiles = keptFiles.value.map((file) =>
    queued.value.find((item) => item.replaces === file.version_id)?.version?.id ?? file.version_id,
  )
  for (const item of queued.value) {
    if (!item.replaces && item.version) nextFiles.push(item.version.id)
  }
  const submit = resubmitFiles.value
  const result = attachmentMode.value
    ? await attaching.run(`files:${current.id}`, { revision: current.revision, media_version_ids: nextFiles, ...(submit ? { submit } : {}) }, (value, key) => api.setFiles(current.id, value, key))
    : await attaching.run(`attach:${current.id}`, { revision: current.revision, media_version_id: nextFiles[0]! }, (value, key) => api.attachFile(current.id, value, key))
  if (result) attached(result)
}
async function retryAttach() {
  const result = await attaching.retry()
  if (result) attached(result as Resource)
}
function attached(result: Resource) {
  entry.value = result
  uploadState.value = 'attached'
  queued.value = []
  removals.value = []
  submitted.value = result.proposal?.state === 'pending'
}

async function cancelUpload() {
  if (cancelling.value || attaching.busy.value || attaching.uncertain.value) return
  uploadAttempt++
  uploadError.value = ''
  cancelling.value = true
  const pending: QueuedFile[] = []
  for (const item of queued.value) {
    if (!item.transfer) continue
    try {
      await item.transfer.cancel()
    } catch (error) {
      if (error instanceof ApiError && error.code === 'cancelled' && !error.uncertain) continue
      pending.push(item)
    }
  }
  queued.value = pending
  removals.value = []
  uploadState.value = ''
  if (pending.length) uploadError.value = 'cancel_pending'
  attaching.dismiss()
  cancelling.value = false
}

async function submit() {
  const current = entry.value
  if (!current) return
  const result = await submitting.run(`submit:${current.id}`, { revision: current.revision }, (value, key) => api.submit(current.id, value, key))
  if (result) {
    entry.value = result
    submitted.value = true
  }
}
async function retrySubmit() {
  const result = await submitting.retry()
  if (result) {
    entry.value = result as Resource
    submitted.value = true
  }
}

function uploadMessage(state: string) {
  return ['created', 'uploading', 'verifying', 'awaiting_approval', 'approved', 'ready', 'cancelled', 'expired', 'rejected', 'attached'].includes(state) ? t(`resources.editor.uploadState.${state}`) : t('resources.editor.uploadState.processing')
}
</script>

<template>
  <div class="stack-lg">
    <PageHeader
      back="/resources"
      :back-label="t('nav.resources')"
      :title="t(id ? 'resources.edit' : 'resources.upload')"
      :description="t('resources.editor.intro')"
    >
      <template #actions>
        <RouterLink
          class="btn"
          to="/me/resources"
        >
          {{ t('me.resources') }}
        </RouterLink>
      </template>
    </PageHeader>

    <AsyncState
      :status="setup.status.value"
      :error="setup.error.value"
      @retry="setup.reload"
    >
      <p
        v-if="!entry && setup.data.value?.categories.length === 0"
        class="notice"
        role="status"
      >
        {{ t('resources.editor.noCategories') }}
      </p>
      <div
        v-else-if="setup.data.value && capabilities"
        class="stack"
      >
        <ol class="stepper">
          <li
            v-for="n in 3"
            :key="n"
          >
            <button
              class="stepper-item"
              type="button"
              :aria-current="viewStep === n ? 'step' : undefined"
              :data-done="n < step || undefined"
              :disabled="n > step"
              @click="viewStep = n"
            >
              {{ t(`resources.editor.step${n}`) }}
            </button>
          </li>
        </ol>
        <MutationNotice
          :busy="saving.busy.value"
          :error="saving.error.value"
          :uncertain="saving.uncertain.value"
          :success="entry && !dirty && !saving.error.value ? t('resources.editor.saved') : ''"
          @retry="retrySave"
        />
        <form
          v-show="viewStep === 1"
          class="card stack"
          @submit.prevent="save"
        >
          <header class="row-between">
            <h2>{{ t('resources.editor.step1') }}</h2>
            <StatusTag :tone="entry && !dirty ? 'success' : 'neutral'">
              {{ t(entry && !dirty ? 'resources.editor.savedState' : dirty || !entry ? 'resources.editor.unsavedState' : 'resources.editor.savedState') }}
            </StatusTag>
          </header>
          <fieldset
            class="stack"
            :disabled="saving.busy.value || saving.uncertain.value"
          >
            <CourseAssociations
              v-if="setup.data.value.canBrowse"
              v-model="metadata"
              :creating="!id && !entry"
              :disabled="saving.busy.value || saving.uncertain.value"
              @enrollment="applyEnrollment"
            />
            <label class="field">
              <span class="field-label">{{ t('resources.editor.title') }}</span>
              <input
                v-model="metadata.title"
                class="input"
                required
                maxlength="200"
              >
            </label>
            <label class="field">
              <span class="field-label">{{ t('resources.editor.description') }}</span>
              <textarea
                v-model="metadata.description"
                class="textarea"
                maxlength="8000"
              />
            </label>
            <div class="form-grid">
              <label class="field">
                <span class="field-label">{{ t('resources.category') }}</span>
                <AppSelect
                  v-model="metadata.category_id"
                  :disabled="!setup.data.value.canBrowse"
                  class="select"
                  required
                  @change="changeCategory"
                >
                  <option
                    v-for="item in setup.data.value.categories"
                    :key="item.id"
                    :value="item.id"
                  >{{ localName(item.names, locale) }}</option>
                </AppSelect>
                <span
                  v-if="!category"
                  class="field-error"
                  role="alert"
                >{{ t('resources.editor.selectCategory') }}</span>
              </label>
              <FieldInput
                v-for="field in category?.fields"
                :key="field.key"
                v-model="metadata.attributes[field.key]"
                :field="field"
              />
              <TagInput
                v-model="tags"
                :label="t('resources.editor.tags')"
              />
              <label class="field">
                <span class="field-label">{{ t('resources.detail.access') }}</span>
                <AppSelect
                  v-model="metadata.access"
                  class="select"
                >
                  <option value="public">{{ t('resources.accessLevel.public') }}</option>
                  <option value="restricted">{{ t('resources.accessLevel.restricted') }}</option>
                </AppSelect>
              </label>
            </div>

            <fieldset class="stack-sm">
              <legend>{{ t('resources.origin.label') }}</legend>
              <div
                class="row"
                role="radiogroup"
                :aria-label="t('resources.origin.label')"
              >
                <label
                  v-for="kind in ['original', 'known', 'unknown'] as const"
                  :key="kind"
                  class="check origin-choice"
                >
                  <input
                    v-model="metadata.origin.kind"
                    type="radio"
                    name="origin"
                    :value="kind"
                  >
                  <span>{{ t(`resources.origin.kinds.${kind}`) }}</span>
                </label>
              </div>
              <label
                v-if="metadata.origin.kind === 'known'"
                class="field"
              >
                <span class="field-label">{{ t('resources.origin.source') }}</span>
                <input
                  v-model="metadata.origin.source"
                  class="input"
                  required
                  maxlength="2000"
                  :placeholder="t('resources.origin.sourcePlaceholder')"
                >
              </label>
              <p
                v-if="metadata.origin.kind === 'unknown'"
                class="field-hint"
              >
                {{ t('resources.origin.unknownHint') }}
              </p>
              <div
                v-if="metadata.origin.kind !== 'original'"
                class="form-grid"
              >
                <label class="field">
                  <span class="field-label">{{ t('resources.origin.author') }}</span>
                  <input
                    v-model="metadata.origin.author"
                    class="input"
                    maxlength="200"
                  >
                </label>
                <label class="field">
                  <span class="field-label">{{ t('resources.origin.license') }}</span>
                  <input
                    v-model="metadata.origin.license"
                    class="input"
                    maxlength="4000"
                  >
                </label>
              </div>
              <div
                v-if="metadata.origin.kind === 'original'"
                class="notice notice-info stack-sm"
              >
                <p class="small">
                  {{ t('resources.origin.consentNotice') }}
                </p>
                <a
                  :href="capabilities.terms.url"
                  target="_blank"
                  rel="noopener noreferrer"
                >{{ t('resources.origin.terms') }}</a>
                <label class="check">
                  <input
                    v-model="consent"
                    type="checkbox"
                    required
                  >
                  <span>{{ t('resources.origin.accept') }}</span>
                </label>
              </div>
            </fieldset>
          </fieldset>
          <div class="form-actions">
            <p
              v-if="courseMissing"
              class="field-hint"
            >
              {{ t('resources.editor.courseRequired') }}
            </p>
            <button
              class="btn btn-primary"
              type="submit"
              :disabled="tagsInvalid || !category || courseMissing || anyBusy || anyUncertain || (!dirty && !!proposal)"
            >
              {{ t(entry ? 'resources.editor.saveChanges' : 'resources.editor.create') }}
            </button>
          </div>
        </form>

        <aside class="stack">
          <section
            v-show="viewStep >= 2"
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
              @dragenter.prevent="!fileDisabled && (!attachmentMode || proposedCount < attachmentLimit) && (dragging = true)"
              @dragover.prevent="!fileDisabled && (!attachmentMode || proposedCount < attachmentLimit) && (dragging = true)"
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
                :disabled="fileDisabled || (attachmentMode && proposedCount >= attachmentLimit)"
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
                :disabled="fileDisabled || !hasFileChanges || targetChanged || proposedCount < 1 || proposedCount > attachmentLimit || intakeLoading || !!intakeReason"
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

          <section
            v-show="viewStep === 3"
            class="card stack"
          >
            <h2>{{ t('resources.editor.step3') }}</h2>
            <p class="small muted">
              {{ t('resources.editor.reviewNotice') }}
            </p>
            <p
              v-if="proposal"
              class="row small"
            >
              <span>{{ t('resources.editor.proposalState') }}</span>
              <StatusTag :tone="proposal.state === 'published' || proposal.state === 'approved' ? 'success' : proposal.state === 'rejected' || proposal.state === 'blocked' ? 'danger' : 'warning'">
                {{ t(`resources.versionState.${proposal.state}`) }}
              </StatusTag>
            </p>
            <MutationNotice
              :busy="submitting.busy.value"
              :error="submitting.error.value"
              :uncertain="submitting.uncertain.value"
              :success="submitted ? t('resources.editor.submitted') : ''"
              @retry="retrySubmit"
            />
            <div class="row">
              <button
                class="btn btn-primary"
                type="button"
                :disabled="submitting.busy.value || submitting.uncertain.value || !canSubmit"
                @click="submit"
              >
                {{ t('resources.editor.submit') }}
              </button>
              <RouterLink
                v-if="entry"
                class="btn btn-ghost"
                :to="`/resources/items/${encodeURIComponent(entry.id)}`"
              >
                {{ t('resources.editor.view') }}
              </RouterLink>
            </div>
          </section>
        </aside>
      </div>
    </AsyncState>
  </div>
</template>

<style scoped>
.attachment-row { overflow-wrap: anywhere; }
.removed-attachment { text-decoration: line-through; }
.stepper { display: flex; flex-wrap: wrap; gap: .375rem; }
.stepper-item { min-height: 36px; padding: .25rem .875rem; border: 0; border-radius: var(--pill); background: var(--fill); color: var(--label-2); font: inherit; font-size: .875rem; cursor: pointer; }
.stepper-item[aria-current="step"] { background: var(--button-fill); color: var(--on-accent); font-weight: 550; }
.stepper-item[data-done]::before { content: "✓ "; color: var(--c-green); }
.stepper-item:disabled { opacity: .5; cursor: default; }
.origin-choice { justify-content: flex-start; gap: .5rem; padding: .375rem .875rem; border-radius: var(--pill); background: var(--fill); }
.origin-choice > span { order: 0; padding: 0; }
.dropzone[data-dragging] .app-file-row { outline: 2px dashed var(--accent); background: var(--accent-soft); }
.upload-progress { width: 100%; height: .5rem; accent-color: var(--accent-fill); }
.layout-aside > aside { position: sticky; inset-block-start: calc(var(--nav-height) + 1.5rem); }
@media (max-width: 960px) { .layout-aside > aside { position: static; } }
</style>
