import { computed, ref, shallowReactive, shallowRef, watch, type Ref } from 'vue'
import { ApiError, errorCode, isUncertain, normalizeCode } from '../../shared/api/errors'
import { useMutation } from '../../shared/composables/async'
import { readyStates, finishedStates, type MediaVersion, resourceFiles, Upload, type Resource, type ResourcesApi } from './api'
import type { useResourceDraft } from './resourceDraft'

interface QueuedFile {
  id: string
  file: File
  replaces?: string
  transfer?: Upload
  version?: MediaVersion
}

export function attachmentVersionIds(kept: { version_id: string }[], queued: { replaces?: string; version?: { id: string } }[]) {
  const nextFiles = kept.map((file) =>
    queued.find((item) => item.replaces === file.version_id)?.version?.id ?? file.version_id,
  )
  for (const item of queued) {
    if (!item.replaces && item.version) nextFiles.push(item.version.id)
  }
  return nextFiles
}

export function useResourceAttachments(
  api: ResourcesApi, draft: ReturnType<typeof useResourceDraft>,
  submitting: ReturnType<typeof useMutation>, submitted: Ref<boolean>,
) {
  const { entry, metadata, capabilities, saving, consent, dirty } = draft
  const attaching = useMutation()
  const queued = shallowRef<QueuedFile[]>([])
  const removals = ref<string[]>([])
  const uploadState = ref('')
  const uploadError = ref('')
  const failedFile = ref('')
  const uploadBusy = ref(false)
  const uploadedBytes = ref(0)
  const uploadTotalBytes = ref(0)
  const cancelling = ref(false)
  const reused = ref(false)
  let uploadAttempt = 0

  const profile = computed(() => capabilities.value?.upload_profiles.find((item) => item.school_id === metadata.value.associations.school_id && item.access === metadata.value.access))
  const attachmentMode = computed(() => capabilities.value?.max_resource_files !== undefined)
  const attachmentLimit = computed(() => capabilities.value?.max_resource_files ?? 1)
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
  const anyBusy = computed(() => saving.busy.value || attaching.busy.value || submitting.busy.value || uploadBusy.value || cancelling.value)
  const anyUncertain = computed(() => saving.uncertain.value || attaching.uncertain.value || submitting.uncertain.value)
  const fileDisabled = computed(() => !entry.value?.owned || entry.value.state === 'blocked' || dirty.value || anyBusy.value || anyUncertain.value ||
    !profile.value || (metadata.value.origin.kind === 'original' && !consent.value) || (!attachmentMode.value && proposal.value?.state !== 'draft'))

  const canSend = computed(() => !fileDisabled.value && hasFileChanges.value && !targetChanged.value &&
    proposedCount.value >= 1 && proposedCount.value <= attachmentLimit.value && !intakeLoading.value && !intakeReason.value)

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

  function toggleRemoval(id: string) {
    attaching.dismiss()
    removals.value = removals.value.includes(id) ? removals.value.filter((value) => value !== id) : [...removals.value, id]
  }

  async function sendFile() {
    const limits = capabilities.value
    const purpose = profile.value?.purpose
    const current = entry.value
    if (!limits || !purpose || !current || !canSend.value) return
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
    const nextFiles = attachmentVersionIds(keptFiles.value, queued.value)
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

  return {
    proposal, anyBusy, anyUncertain,
    attaching, queued, removals, uploadState, uploadError, failedFile, uploadBusy, uploadedBytes,
    uploadTotalBytes, cancelling, reused, profile, attachmentMode, attachmentLimit, intakeReason,
    intakeLoading, intakeRefresh, attachedFiles, proposedCount, hasFileChanges, targetChanged,
    resubmitFiles, fileDisabled, canSend, pickFiles, toggleRemoval, sendFile, retryAttach, cancelUpload,
  }
}
