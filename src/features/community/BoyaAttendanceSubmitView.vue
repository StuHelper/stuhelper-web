<script setup lang="ts">
import { useQueryClient } from '@tanstack/vue-query'
import { CheckCircle2, CircleHelp, Trash2, Upload } from 'lucide-vue-next'
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { errorCode } from '../../shared/api/errors'
import { MediaUploadApi } from '../../shared/api/media-upload'
import { useMutation, useScopedInfiniteQuery, useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes, useQueryScope } from '../../shared/query'
import { useHttp } from '../../shared/session'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import PageHeader from '../../shared/ui/PageHeader.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { useErrorText } from '../../shared/ui/messages'
import { toast } from '../../shared/ui/toast'
import { useCampusId } from '../account/access'
import mpCodeExampleUrl from './assets/mp-code-example.png'
import qrExampleUrl from './assets/qr-example.png'
import QrCodeImage from './QrCodeImage.vue'
import {
  allowedCommunityImageTypes,
  boyaMaterialPurpose,
  uploadCommunityImage,
  useCommunityApi,
  type BoyaAttendanceMethod,
  type BoyaAttendanceStage,
  type BoyaAttendanceTag,
  type BoyaMaterial,
  type BoyaQrAttachment,
  type CreateBoyaMaterial,
} from './api'
import {
  aggregateAttendanceTags,
  attendanceMethods,
  attendanceStages,
  formatAttendanceSummary,
  formatAttendanceTag,
  formatCourseAttendance,
  normalizeAttendanceStages,
} from './attendance'
import { processBoyaAttachment } from './qrMedia'

const props = defineProps<{ id: string }>()

const { t } = useI18n()
const router = useRouter()
const errorText = useErrorText()
const http = useHttp()
const campusId = useCampusId()
const api = useCommunityApi()
const mediaApi = new MediaUploadApi(http)
const queryClient = useQueryClient()
const queryScope = useQueryScope()

const course = useScopedQuery(
  (scope) => queryKeys.community.boyaCourse(scope, props.id),
  (signal) => api.getBoyaCourse(campusId.value, props.id, signal),
  {
    enabled: () => Boolean(campusId.value && props.id),
    keepData: true,
    staleTime: staleTimes.feed,
  },
)

const materials = useScopedInfiniteQuery<BoyaMaterial>(
  (scope) => queryKeys.community.boyaMaterials(scope, props.id, { school: campusId.value }),
  (cursor, signal) => api.listBoyaMaterials(campusId.value, props.id, { ...(cursor ? { cursor } : {}), limit: 50 }, signal),
  {
    enabled: () => Boolean(campusId.value && props.id),
    keepRows: true,
    staleTime: staleTimes.feed,
  },
)

type LocationChoice = 'unknown' | 'yes' | 'no'
type QrCodeType = 'qr' | 'miniprogram'
type SlotName = 'check_in' | 'check_out'
type SlotAttachment =
  | { kind: 'qr'; qrPayload: string }
  | { kind: 'image'; id: string; preview: string; name: string; fromMiniProgram?: boolean }

const selectedMethods = reactive<Record<BoyaAttendanceMethod, boolean>>({
  self: false,
  qr: false,
  signature: false,
  roll_call: false,
})

const stagesByMethod = reactive<Record<BoyaAttendanceMethod, BoyaAttendanceStage[]>>({
  self: [],
  qr: [],
  signature: [],
  roll_call: [],
})

const qrLocation = ref<LocationChoice>('unknown')
const qrCodeType = ref<QrCodeType>('qr')
const anonymous = ref(false)
const checkInSlot = ref<SlotAttachment | null>(null)
const checkOutSlot = ref<SlotAttachment | null>(null)
const uploading = reactive<Record<SlotName, boolean>>({
  check_in: false,
  check_out: false,
})
const slotSeq: Record<SlotName, number> = {
  check_in: 0,
  check_out: 0,
}
let unmounted = false
const anyUploading = computed(() => uploading.check_in || uploading.check_out)
const uploadError = ref('')
const codeGuideOpen = ref(false)
const submitMutation = useMutation()

onBeforeUnmount(() => {
  unmounted = true
  slotSeq.check_in += 1
  slotSeq.check_out += 1
  if (checkInSlot.value?.kind === 'image') URL.revokeObjectURL(checkInSlot.value.preview)
  if (checkOutSlot.value?.kind === 'image') URL.revokeObjectURL(checkOutSlot.value.preview)
})

type SlotInputKey = 'check_in' | 'check_out'
const slotInputs: Record<SlotInputKey, HTMLInputElement | null> = {
  check_in: null,
  check_out: null,
}

function bindSlotInput(key: SlotInputKey, el: unknown) {
  slotInputs[key] = el instanceof HTMLInputElement ? el : null
}

function triggerSlotInput(key: SlotInputKey) {
  slotInputs[key]?.click()
}

const activeMethods = computed(() => attendanceMethods.filter((method) => selectedMethods[method]))
const canUploadCheckIn = computed(() => selectedMethods.qr && stagesByMethod.qr.includes('check_in'))
const canUploadCheckOut = computed(() => selectedMethods.qr && stagesByMethod.qr.includes('check_out'))
const hasDecodedQr = computed(() => checkInSlot.value?.kind === 'qr' || checkOutSlot.value?.kind === 'qr')

const draftTags = computed<BoyaAttendanceTag[]>(() => activeMethods.value.map((method) => ({
  method,
  stages: normalizeAttendanceStages(stagesByMethod[method]),
  ...(method === 'qr' && qrLocation.value !== 'unknown' ? { has_location: qrLocation.value === 'yes' } : {}),
})))

const currentAttendance = computed(() => (
  course.data.value
    ? formatCourseAttendance(course.data.value, t)
    : { mode: 'none' as const, sourceLabel: '', summary: t('community.boya.attendance.none'), tags: [] }
))

const previewSummary = computed(() => (
  draftTags.value.length ? formatAttendanceSummary(draftTags.value, t) : t('community.boya.attendance.selectMethodHint')
))

const projectedSummary = computed(() => {
  if (!draftTags.value.length) return currentAttendance.value.summary
  const merged = aggregateAttendanceTags([
    ...materials.items.value,
    { id: 'zzz-preview', created_at: '9999-12-31T23:59:59Z', state: 'published', attendance_tags: draftTags.value },
  ])
  return formatAttendanceSummary(merged, t)
})

function selectQrCodeType(next: QrCodeType) {
  if (next === 'miniprogram' && hasDecodedQr.value) return
  qrCodeType.value = next
}

function clearSlot(slot: SlotName) {
  slotSeq[slot] += 1
  uploading[slot] = false
  const target = slot === 'check_in' ? checkInSlot : checkOutSlot
  if (target.value?.kind === 'image') {
    URL.revokeObjectURL(target.value.preview)
  }
  target.value = null
}

async function copyQrPayload(payload: string) {
  if (!payload) return
  try {
    if (!navigator.clipboard?.writeText) {
      toast(t('community.boya.copyFailed'))
      return
    }
    await navigator.clipboard.writeText(payload)
    toast(t('community.boya.copiedToast'))
  } catch {
    toast(t('community.boya.copyFailed'))
  }
}

function toggleMethod(method: BoyaAttendanceMethod) {
  uploadError.value = ''
  const next = !selectedMethods[method]
  selectedMethods[method] = next
  if (!next) {
    stagesByMethod[method] = []
    if (method === 'qr') {
      qrLocation.value = 'unknown'
      qrCodeType.value = 'qr'
      clearSlot('check_in')
      clearSlot('check_out')
    }
    return
  }
  if (method === 'self') {
    stagesByMethod.self = ['check_in', 'check_out']
  }
}

function toggleMethodStage(method: BoyaAttendanceMethod, stage: BoyaAttendanceStage) {
  uploadError.value = ''
  const list = stagesByMethod[method]
  const idx = list.indexOf(stage)
  if (idx >= 0) {
    list.splice(idx, 1)
    if (method === 'qr') clearSlot(stage)
  } else {
    stagesByMethod[method] = normalizeAttendanceStages([...list, stage])
  }
}

async function onSelectSlotFile(slot: SlotName, event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (slot === 'check_in' && !canUploadCheckIn.value) return
  if (slot === 'check_out' && !canUploadCheckOut.value) return
  uploadError.value = ''
  const seq = ++slotSeq[slot]
  const isStale = () => unmounted || seq !== slotSeq[slot] || (slot === 'check_in' ? !canUploadCheckIn.value : !canUploadCheckOut.value)
  uploading[slot] = true
  try {
    const startedAsMiniProgram = qrCodeType.value === 'miniprogram'
    const processed = startedAsMiniProgram
      ? await processBoyaAttachment(file)
      : await processBoyaAttachment(file, {
        serverDecode: async (blob) => {
          try {
            const res = await api.decodeBoyaQrCode(campusId.value, blob)
            return res.matched && res.qr_payload ? res.qr_payload : null
          } catch {
            return null
          }
        },
      })
    if (isStale()) {
      if (processed.kind === 'image') URL.revokeObjectURL(processed.previewUrl)
      return
    }
    if (processed.kind === 'qr') {
      if (startedAsMiniProgram) {
        qrCodeType.value = 'qr'
      }
      const target = slot === 'check_in' ? checkInSlot : checkOutSlot
      if (target.value?.kind === 'image') URL.revokeObjectURL(target.value.preview)
      target.value = { kind: 'qr', qrPayload: processed.qrPayload }
      toast(t(startedAsMiniProgram ? 'community.boya.switchedToQrToast' : 'community.boya.qrAutoDecodedBadge'))
      return
    }
    if (!allowedCommunityImageTypes.includes(processed.file.type as (typeof allowedCommunityImageTypes)[number])) {
      URL.revokeObjectURL(processed.previewUrl)
      uploadError.value = t('community.composer.imageType')
      return
    }
    const versionId = await uploadCommunityImage(mediaApi, processed.file, boyaMaterialPurpose)
    if (isStale()) {
      URL.revokeObjectURL(processed.previewUrl)
      return
    }
    const target = slot === 'check_in' ? checkInSlot : checkOutSlot
    if (target.value?.kind === 'image') URL.revokeObjectURL(target.value.preview)
    target.value = {
      kind: 'image',
      id: versionId,
      preview: processed.previewUrl,
      name: processed.file.name,
      ...(startedAsMiniProgram ? { fromMiniProgram: true } : {}),
    }
  } catch (error) {
    if (!isStale()) {
      const code = errorCode(error)
      uploadError.value = code === 'capacity_exceeded' ? t('community.imageTooLarge') : errorText(code)
    }
  } finally {
    if (seq === slotSeq[slot]) {
      uploading[slot] = false
    }
  }
}

function toRequestAttachment(slot: SlotAttachment | null): BoyaQrAttachment | undefined {
  if (!slot) return undefined
  return slot.kind === 'qr' ? { qr_payload: slot.qrPayload } : { image: slot.id }
}

async function handleMaterialSaved(receipt: { state?: string } | undefined) {
  if (!receipt) return
  toast(t(receipt.state === 'pending_review' ? 'community.composer.submittedReview' : 'community.boya.materialShared'))
  void queryClient.invalidateQueries({ queryKey: queryKeys.community.boyaCourse(queryScope.value, props.id) })
  void queryClient.invalidateQueries({ queryKey: queryKeys.community.boyaMaterials(queryScope.value, props.id) })
  void queryClient.invalidateQueries({ queryKey: queryKeys.community.boyaCourses(queryScope.value) })
  await router.replace(`/community/boya/${encodeURIComponent(props.id)}`)
}

async function submitMaterial() {
  if (anyUploading.value || submitMutation.busy.value) return
  if (!draftTags.value.length) {
    uploadError.value = t('community.boya.attendance.methodRequired')
    return
  }
  if (draftTags.value.some((tag) => tag.stages.length === 0)) {
    uploadError.value = t('community.boya.attendance.stageRequiredPerMethod')
    return
  }
  uploadError.value = ''
  const checkInAttachment = canUploadCheckIn.value ? toRequestAttachment(checkInSlot.value) : undefined
  const checkOutAttachment = canUploadCheckOut.value ? toRequestAttachment(checkOutSlot.value) : undefined
  const payload: CreateBoyaMaterial = {
    attendance_tags: draftTags.value,
    ...(checkInAttachment ? { check_in_attachment: checkInAttachment } : {}),
    ...(checkOutAttachment ? { check_out_attachment: checkOutAttachment } : {}),
    anonymous: anonymous.value,
  }
  const receipt = await submitMutation.run('boya-material', payload, (data, key) =>
    api.createBoyaMaterial(campusId.value, props.id, data, key),
  )
  await handleMaterialSaved(receipt)
}

async function retrySubmit() {
  const receipt = await submitMutation.retry() as { state?: string } | undefined
  await handleMaterialSaved(receipt)
}
</script>

<template>
  <div class="stack boya-submit-page">
    <PageHeader
      :title="t('community.boya.addAttendanceBtn')"
      :eyebrow="course.data.value?.course_name || t('community.channels.boya')"
      :back="`/community/boya/${encodeURIComponent(id)}`"
      :back-label="t('community.boya.viewDetailBtn')"
    />

    <ErrorNotice
      v-if="course.status.value === 'error'"
      :code="course.error.value"
      @retry="course.reload()"
    />

    <form
      id="boya-attendance-submit-form"
      class="card stack boya-submit-card"
      @submit.prevent="submitMaterial"
    >
      <div class="boya-context-bar">
        <span class="subtle small">{{ t('community.boya.attendance.currentStatus') }}</span>
        <span class="boya-context-val">{{ currentAttendance.summary }}</span>
      </div>

      <div class="field">
        <span class="boya-field-title">{{ t('community.boya.attendance.methodsLabel') }}</span>
        <div class="boya-chip-row">
          <button
            v-for="method in attendanceMethods"
            :key="method"
            type="button"
            class="d-chip"
            :data-method-toggle="method"
            :aria-pressed="selectedMethods[method]"
            @click="toggleMethod(method)"
          >
            {{ t(`community.boya.attendance.methods.${method}`) }}
          </button>
        </div>
        <p class="subtle small">
          {{ t('community.boya.attendance.methodsHint') }}
        </p>
      </div>

      <div
        v-if="activeMethods.length"
        class="stack-sm"
      >
        <section
          v-for="method in activeMethods"
          :key="`panel-${method}`"
          class="boya-method-card"
          :data-method-panel="method"
        >
          <div class="row-between boya-method-head">
            <span class="boya-method-name">{{ t(`community.boya.attendance.methods.${method}`) }}</span>
            <span class="community-tag community-tag-attendance">{{ formatAttendanceTag({
              method,
              stages: stagesByMethod[method],
              ...(method === 'qr' && qrLocation !== 'unknown' ? { has_location: qrLocation === 'yes' } : {}),
            }, t) }}</span>
          </div>

          <div class="boya-method-sub">
            <span class="subtle small">{{ t('community.boya.attendance.methodStagesLabel') }}</span>
            <div class="boya-chip-row">
              <button
                v-for="stage in attendanceStages"
                :key="`${method}-${stage}`"
                type="button"
                class="d-chip"
                :data-stage-toggle="`${method}:${stage}`"
                :aria-pressed="stagesByMethod[method].includes(stage)"
                @click="toggleMethodStage(method, stage)"
              >
                {{ t(`community.boya.attendance.stages.${stage}`) }}
              </button>
            </div>
          </div>

          <template v-if="method === 'qr'">
            <div class="boya-method-sub">
              <span class="subtle small">{{ t('community.boya.attendance.qrLocationLabel') }}</span>
              <div class="boya-chip-row">
                <button
                  v-for="choice in (['unknown', 'yes', 'no'] as const)"
                  :key="choice"
                  type="button"
                  class="d-chip"
                  :data-qr-location="choice"
                  :aria-pressed="qrLocation === choice"
                  @click="qrLocation = choice"
                >
                  {{ t(`community.boya.attendance.locationOptions.${choice}`) }}
                </button>
              </div>
            </div>

            <div class="boya-method-sub">
              <div class="boya-type-header">
                <span class="subtle small">{{ t('community.boya.codeTypeLabel') }}</span>
                <button
                  type="button"
                  class="boya-help-pill"
                  data-code-guide-trigger
                  @click="codeGuideOpen = true"
                >
                  <CircleHelp
                    class="boya-help-ico"
                    aria-hidden="true"
                  />
                  <span>{{ t('community.boya.codeGuideTitle') }}</span>
                </button>
              </div>
              <div class="boya-chip-row">
                <button
                  type="button"
                  class="d-chip"
                  data-qr-code-type="qr"
                  :aria-pressed="qrCodeType === 'qr'"
                  @click="selectQrCodeType('qr')"
                >
                  {{ t('community.boya.codeGuideQrLabel') }}
                </button>
                <button
                  type="button"
                  class="d-chip"
                  data-qr-code-type="miniprogram"
                  :aria-pressed="qrCodeType === 'miniprogram'"
                  :disabled="hasDecodedQr"
                  :aria-describedby="hasDecodedQr ? 'boya-qr-switch-hint' : undefined"
                  @click="selectQrCodeType('miniprogram')"
                >
                  {{ t('community.boya.codeGuideMiniLabel') }}
                </button>
              </div>
              <p
                v-if="hasDecodedQr"
                id="boya-qr-switch-hint"
                class="subtle small"
              >
                {{ t('community.boya.clearQrBeforeSwitchToast') }}
              </p>
            </div>

            <p
              v-if="!canUploadCheckIn && !canUploadCheckOut"
              class="subtle small boya-unlock-hint"
            >
              {{ t('community.boya.unlockStageHint') }}
            </p>

            <div
              v-if="canUploadCheckIn"
              class="boya-slot-box stack-sm"
              data-slot="check_in"
            >
              <div class="row-between">
                <span class="boya-slot-title">{{ t('community.boya.checkInSlotTitle') }}</span>
                <button
                  v-if="checkInSlot"
                  type="button"
                  class="btn btn-sm btn-ghost"
                  data-clear-slot="check_in"
                  @click="clearSlot('check_in')"
                >
                  <Trash2
                    class="inline-ico"
                    aria-hidden="true"
                  />
                </button>
              </div>
              <input
                :ref="(el) => bindSlotInput('check_in', el)"
                data-slot-input="check_in"
                type="file"
                accept="image/*"
                hidden
                @change="onSelectSlotFile('check_in', $event)"
              >
              <div
                v-if="!checkInSlot"
                class="boya-upload-row"
              >
                <button
                  type="button"
                  class="btn btn-sm btn-primary"
                  :disabled="uploading.check_in"
                  @click="triggerSlotInput('check_in')"
                >
                  <Upload
                    class="inline-ico"
                    aria-hidden="true"
                  /> {{ t('community.boya.uploadSlotAction') }}
                </button>
              </div>
              <div
                v-else-if="checkInSlot.kind === 'qr'"
                class="boya-slot-preview stack-sm"
              >
                <span class="community-tag community-tag-attendance">{{ t('community.boya.qrAutoDecodedBadge') }}</span>
                <QrCodeImage
                  :payload="checkInSlot.qrPayload"
                  :alt="t('community.boya.checkInSlotTitle')"
                  compact
                />
                <div class="boya-qr-payload-row">
                  <span class="subtle small">{{ t('community.boya.qrPayloadLabel') }}</span>
                  <button
                    type="button"
                    class="boya-qr-payload-link"
                    data-copy-qr-payload
                    @click="copyQrPayload(checkInSlot.qrPayload)"
                  >
                    {{ checkInSlot.qrPayload }}
                  </button>
                </div>
              </div>
              <div
                v-else
                class="boya-slot-preview stack-sm"
              >
                <div class="boya-preview-item">
                  <img
                    :src="checkInSlot.preview"
                    :alt="checkInSlot.name"
                  >
                </div>
                <p
                  v-if="!checkInSlot.fromMiniProgram"
                  class="boya-not-qr-hint"
                >
                  {{ t('community.boya.qrNotDetectedHint') }}
                </p>
              </div>
            </div>

            <div
              v-if="canUploadCheckOut"
              class="boya-slot-box stack-sm"
              data-slot="check_out"
            >
              <div class="row-between">
                <span class="boya-slot-title">{{ t('community.boya.checkOutSlotTitle') }}</span>
                <button
                  v-if="checkOutSlot"
                  type="button"
                  class="btn btn-sm btn-ghost"
                  data-clear-slot="check_out"
                  @click="clearSlot('check_out')"
                >
                  <Trash2
                    class="inline-ico"
                    aria-hidden="true"
                  />
                </button>
              </div>
              <input
                :ref="(el) => bindSlotInput('check_out', el)"
                data-slot-input="check_out"
                type="file"
                accept="image/*"
                hidden
                @change="onSelectSlotFile('check_out', $event)"
              >
              <div
                v-if="!checkOutSlot"
                class="boya-upload-row"
              >
                <button
                  type="button"
                  class="btn btn-sm btn-primary"
                  :disabled="uploading.check_out"
                  @click="triggerSlotInput('check_out')"
                >
                  <Upload
                    class="inline-ico"
                    aria-hidden="true"
                  /> {{ t('community.boya.uploadSlotAction') }}
                </button>
              </div>
              <div
                v-else-if="checkOutSlot.kind === 'qr'"
                class="boya-slot-preview stack-sm"
              >
                <span class="community-tag community-tag-attendance">{{ t('community.boya.qrAutoDecodedBadge') }}</span>
                <QrCodeImage
                  :payload="checkOutSlot.qrPayload"
                  :alt="t('community.boya.checkOutSlotTitle')"
                  compact
                />
                <div class="boya-qr-payload-row">
                  <span class="subtle small">{{ t('community.boya.qrPayloadLabel') }}</span>
                  <button
                    type="button"
                    class="boya-qr-payload-link"
                    data-copy-qr-payload
                    @click="copyQrPayload(checkOutSlot.qrPayload)"
                  >
                    {{ checkOutSlot.qrPayload }}
                  </button>
                </div>
              </div>
              <div
                v-else
                class="boya-slot-preview stack-sm"
              >
                <div class="boya-preview-item">
                  <img
                    :src="checkOutSlot.preview"
                    :alt="checkOutSlot.name"
                  >
                </div>
                <p
                  v-if="!checkOutSlot.fromMiniProgram"
                  class="boya-not-qr-hint"
                >
                  {{ t('community.boya.qrNotDetectedHint') }}
                </p>
              </div>
            </div>
          </template>
        </section>
      </div>

      <div class="boya-preview-box">
        <div class="row-between">
          <span class="subtle small">{{ t('community.boya.attendance.previewLabel') }}</span>
          <span class="community-tag community-tag-attendance">
            <CheckCircle2
              class="inline-ico"
              aria-hidden="true"
            /> {{ previewSummary }}
          </span>
        </div>
        <div class="row-between">
          <span class="subtle small">{{ t('community.boya.attendance.previewAfterLabel') }}</span>
          <span class="boya-context-val">{{ projectedSummary }}</span>
        </div>
      </div>

      <label class="boya-check">
        <input
          v-model="anonymous"
          type="checkbox"
        >
        <span>{{ t('community.composer.anonymous') }}</span>
      </label>

      <p
        v-if="uploadError"
        class="notice notice-error"
        role="alert"
      >
        {{ uploadError }}
      </p>
      <MutationNotice
        :busy="submitMutation.busy.value"
        :error="submitMutation.error.value"
        :uncertain="submitMutation.uncertain.value"
        @retry="retrySubmit"
      />

      <div class="boya-submit-actions">
        <RouterLink
          class="btn"
          :to="`/community/boya/${encodeURIComponent(id)}`"
        >
          {{ t('common.cancel') }}
        </RouterLink>
        <button
          type="submit"
          class="btn btn-primary"
          :disabled="anyUploading || submitMutation.busy.value"
        >
          {{ t('common.submit') }}
        </button>
      </div>
    </form>

    <SheetDialog
      :open="codeGuideOpen"
      :title="t('community.boya.codeGuideTitle')"
      @close="codeGuideOpen = false"
    >
      <div
        class="stack-sm"
        data-code-guide-modal
      >
        <div class="boya-guide-grid">
          <div class="boya-guide-card">
            <img
              class="boya-guide-img"
              :src="qrExampleUrl"
              :alt="t('community.boya.codeGuideQrLabel')"
            >
            <span class="boya-guide-caption">{{ t('community.boya.codeGuideQrLabel') }}</span>
          </div>
          <div class="boya-guide-card">
            <img
              class="boya-guide-img"
              :src="mpCodeExampleUrl"
              :alt="t('community.boya.codeGuideMiniLabel')"
            >
            <span class="boya-guide-caption">{{ t('community.boya.codeGuideMiniLabel') }}</span>
          </div>
        </div>
        <p class="boya-guide-desc">
          {{ t('community.boya.codeGuideDesc') }}
        </p>
        <div class="sheet-actions">
          <button
            type="button"
            class="btn btn-primary"
            @click="codeGuideOpen = false"
          >
            {{ t('community.boya.codeGuideClose') }}
          </button>
        </div>
      </div>
    </SheetDialog>
  </div>
</template>

<style scoped>
.boya-submit-page { max-inline-size: 46rem; }
.boya-submit-card { gap: .875rem; }
.boya-context-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
  padding: .5rem .75rem;
  border-radius: var(--radius-sm);
  background: var(--bg);
}
.boya-context-val { font-size: .875rem; font-weight: 650; color: var(--accent); overflow-wrap: anywhere; }
.boya-field-title { font-weight: 620; font-size: .9375rem; }
.boya-chip-row { display: flex; flex-wrap: wrap; gap: .375rem; }
.boya-method-card {
  display: grid;
  gap: .5rem;
  padding: .625rem .75rem;
  border-radius: var(--radius-sm);
  background: var(--bg);
  border: .5px solid var(--separator);
}
.boya-method-head { gap: .5rem; }
.boya-method-name { font-size: .9375rem; font-weight: 650; color: var(--label); }
.boya-method-sub { display: grid; gap: .375rem; }
.boya-unlock-hint { margin: 0; padding: .375rem .5rem; border-radius: var(--radius-sm); background: var(--surface); }
.boya-slot-box { padding: .5rem 0 0; border-block-start: .5px solid var(--separator); background: transparent; border-radius: 0; }
.boya-slot-title { font-size: .8125rem; font-weight: 620; }
.boya-upload-row { display: flex; flex-wrap: wrap; gap: .5rem; }
.boya-slot-preview { align-items: flex-start; }
.boya-preview-item { inline-size: 7rem; block-size: 7rem; overflow: hidden; border-radius: var(--radius-sm); background: var(--fill); }
.boya-preview-item img { display: block; inline-size: 100%; block-size: 100%; object-fit: cover; }
.boya-preview-box {
  display: grid;
  gap: .375rem;
  padding: .625rem .75rem;
  border-radius: var(--radius-sm);
  background: var(--info-soft);
}
.boya-check { display: inline-flex; align-items: center; gap: .5rem; font-size: .875rem; cursor: pointer; }
.boya-submit-actions { display: flex; justify-content: flex-end; gap: .5rem; flex-wrap: wrap; }
.community-tag { display: inline-flex; align-items: center; gap: .25rem; padding: .125rem .625rem; border-radius: var(--pill); background: var(--fill); color: var(--label-2); font-size: .75rem; font-weight: 600; }
.community-tag-attendance { background: var(--info-soft); color: var(--info); }
.inline-ico { inline-size: .875rem; block-size: .875rem; vertical-align: middle; }
.d-chip:disabled { opacity: .45; cursor: not-allowed; }
.boya-type-header { display: flex; align-items: center; flex-wrap: wrap; gap: .5rem; }
.boya-help-pill {
  display: inline-flex;
  align-items: center;
  gap: .25rem;
  padding: .1875rem .625rem;
  border: 0;
  border-radius: var(--pill);
  background: var(--info-soft);
  color: var(--info);
  font-size: .75rem;
  font-weight: 600;
  line-height: 1.25;
  cursor: pointer;
}
.boya-help-ico { inline-size: .875rem; block-size: .875rem; display: block; flex: none; }
.boya-qr-payload-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: .125rem; line-height: 1.45; }
.boya-qr-payload-link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-size: .8125rem;
  text-decoration: underline;
  word-break: break-all;
  text-align: start;
  cursor: pointer;
}
.boya-not-qr-hint { margin: 0; font-size: .8125rem; line-height: 1.5; color: var(--label-2); }
.boya-guide-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .75rem; }
.boya-guide-card { display: flex; flex-direction: column; align-items: center; gap: .375rem; }
.boya-guide-img {
  inline-size: 7.5rem;
  block-size: 7.5rem;
  padding: .375rem;
  border-radius: var(--radius-sm);
  background: #ffffff;
  border: .5px solid var(--separator);
  object-fit: contain;
}
.boya-guide-caption { font-size: .8125rem; font-weight: 600; color: var(--label); }
.boya-guide-desc {
  margin: 0;
  padding: .5rem .625rem;
  border-radius: var(--radius-sm);
  background: var(--bg);
  font-size: .8125rem;
  line-height: 1.5;
  color: var(--label-2);
}
</style>
