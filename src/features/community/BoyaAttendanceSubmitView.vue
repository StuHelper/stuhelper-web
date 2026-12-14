<script setup lang="ts">
import { useQueryClient } from '@tanstack/vue-query'
import { CheckCircle2, CircleHelp } from 'lucide-vue-next'
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useMutation, useScopedInfiniteQuery, useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes, useQueryScope } from '../../shared/query'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import PageHeader from '../../shared/ui/PageHeader.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { toast } from '../../shared/ui/toast'
import { useCampusId } from '../account/access'
import mpCodeExampleUrl from './assets/mp-code-example.png'
import qrExampleUrl from './assets/qr-example.png'
import BoyaAttachmentSlot from './BoyaAttachmentSlot.vue'
import { toRequestAttachment, useBoyaAttachments } from './boyaAttachments'
import {
  useCommunityApi,
  type BoyaAttendanceMethod,
  type BoyaAttendanceStage,
  type BoyaAttendanceTag,
  type BoyaMaterial,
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

const props = defineProps<{ id: string }>()

const { t } = useI18n()
const router = useRouter()
const campusId = useCampusId()
const api = useCommunityApi()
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
const anonymous = ref(false)
const codeGuideOpen = ref(false)
const submitMutation = useMutation()

const {
  checkInSlot, checkOutSlot, uploadingSlot, uploadError, qrCodeType, hasDecodedQr, canUploadMedia,
  clearSlot, selectQrCodeType, onSelectSlotFile,
} = useBoyaAttachments()

const activeMethods = computed(() => attendanceMethods.filter((method) => selectedMethods[method]))
const canUploadCheckIn = computed(() => selectedMethods.qr && stagesByMethod.qr.includes('check_in'))
const canUploadCheckOut = computed(() => selectedMethods.qr && stagesByMethod.qr.includes('check_out'))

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

async function submitMaterial() {
  if (uploadingSlot.value || submitMutation.busy.value || submitMutation.uncertain.value) return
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
  if (receipt) await completeSubmission(receipt)
}

async function retrySubmission() {
  const receipt = await submitMutation.retry()
  if (receipt && typeof receipt === 'object' && 'state' in receipt) await completeSubmission(receipt)
}

async function completeSubmission(receipt: { state: unknown }) {
  toast(t(receipt.state === 'pending_review' ? 'community.composer.submittedReview' : 'community.boya.materialShared'))
  void queryClient.invalidateQueries({ queryKey: queryKeys.community.boyaCourse(queryScope.value, props.id) })
  void queryClient.invalidateQueries({ queryKey: queryKeys.community.boyaMaterials(queryScope.value, props.id) })
  void queryClient.invalidateQueries({ queryKey: queryKeys.community.boyaCourses(queryScope.value) })
  await router.replace(`/community/boya/${encodeURIComponent(props.id)}`)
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
                  :title="hasDecodedQr ? t('community.boya.clearQrBeforeSwitchToast') : undefined"
                  @click="selectQrCodeType('miniprogram')"
                >
                  {{ t('community.boya.codeGuideMiniLabel') }}
                </button>
              </div>
            </div>

            <p
              v-if="!canUploadCheckIn && !canUploadCheckOut"
              class="subtle small boya-unlock-hint"
            >
              {{ t('community.boya.unlockStageHint') }}
            </p>

            <BoyaAttachmentSlot
              v-if="canUploadCheckIn"
              stage="check_in"
              :title="t('community.boya.checkInSlotTitle')"
              :attachment="checkInSlot"
              :busy="Boolean(uploadingSlot)"
              :can-upload-media="canUploadMedia"
              @clear="clearSlot('check_in')"
              @select="onSelectSlotFile('check_in', $event)"
            />
            <BoyaAttachmentSlot
              v-if="canUploadCheckOut"
              stage="check_out"
              :title="t('community.boya.checkOutSlotTitle')"
              :attachment="checkOutSlot"
              :busy="Boolean(uploadingSlot)"
              :can-upload-media="canUploadMedia"
              @clear="clearSlot('check_out')"
              @select="onSelectSlotFile('check_out', $event)"
            />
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
        @retry="retrySubmission"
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
          :disabled="Boolean(uploadingSlot) || submitMutation.busy.value || submitMutation.uncertain.value"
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
