<script setup lang="ts">
import ActionError from './ActionError.vue'
import CheckGate from './CheckGate.vue'
import EmailTransferNotice from './EmailTransferNotice.vue'
import EmailCodeStep from './EmailCodeStep.vue'
import AppSelect from '../../shared/ui/AppSelect.vue'
import { CircleCheck, Copy, RefreshCw } from 'lucide-vue-next'
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { useNow } from '../../shared/composables/clock'
import { useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import { useLeaveGuard } from '../../shared/composables/leave'
import { isolate } from '../../shared/format'
import { useSession } from '../../shared/session'
import CollapseSection from '../../shared/ui/CollapseSection.vue'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import { toast } from '../../shared/ui/toast'
import { safeNext, useAccess } from '../account/access'
import MeLayout from '../account/MeLayout.vue'
import { maskedIdentity, stages, useVerification } from './api'
import CameraCapture from './CameraCapture.vue'
import MaterialThumb from './MaterialThumb.vue'
import MethodPicker from './MethodPicker.vue'
import SchoolDataEntry from './SchoolDataEntry.vue'
import SchoolPicker from './SchoolPicker.vue'
import VerificationRoles from './VerificationRoles.vue'
import VerificationStatus from './VerificationStatus.vue'
import { useVerificationFlow } from './flow'
import { useMarketConsent } from './market-consent'
import ConfirmDialog from '../../shared/ui/ConfirmDialog.vue'

// 学生认证和实名认证是两个页面，共用同一套流程。实名认证放在账号与安全下面。
// 学生认证页从上到下回答三件事：现在是什么状态、可以选哪种方式、下一步做什么。

const props = withDefaults(defineProps<{ scope?: 'student' | 'identity' }>(), { scope: 'student' })
const { t, te, locale } = useI18n()
const format = useFormat()
const flow = useVerificationFlow()
const route = useRoute()
const api = useVerification()
// Seconds left of a cooldown the server set after repeated failed checks.
const now = useNow(1000, () => flow.cooldownUntil.value > now.value)
const cooldownSeconds = computed(() => Math.max(0, Math.ceil((flow.cooldownUntil.value - now.value) / 1000)))
// During a cooldown the countdown replaces the generic "too many attempts" message.
const shownError = computed(() => (cooldownSeconds.value > 0 && flow.error.value === 'rate_limited' ? '' : flow.error.value))
const canChangeToManual = computed(() => shownError.value === 'school_manual_review_required'
  && flow.availableMethods.value.includes('manual_material_review') && flow.methodAllowed('manual_material_review'))
function changeToManual() {
  flow.backToMethod()
  flow.chooseMethod('manual_material_review')
}
const { form, removal } = flow
const session = useSession()
watch(() => session.state.value, state => { if (state === 'member') void flow.reload() }, { immediate: true })
const applicationLink = computed(() => {
  const id = route.query.application
  return props.scope === 'student' && typeof id === 'string' && id.length <= 128 ? id : ''
})
const linked = useScopedQuery(
  (scope) => [...queryKeys.scopePrefix(scope), 'verification', 'application', applicationLink.value],
  (signal) => api.get('Application', `/api/v1/verification/applications/${encodeURIComponent(applicationLink.value)}`, signal),
  { immediate: false, staleTime: staleTimes.sensitive },
)
watch([applicationLink, () => session.state.value, () => session.session.value?.profile.id], ([id, state]) => {
  if (id && state === 'member') void linked.reload()
  else linked.clear()
}, { immediate: true })
const linkedApplication = computed(() => {
  const item = linked.data.value
  if (item?.id === applicationLink.value && flow.isStudentApplication(item)) {
    return flow.applications.value.find(row => row.id === item.id) ?? item
  }
  return undefined
})
const linkedError = computed(() => linked.error.value || (linked.status.value === 'ready' && !linkedApplication.value ? 'not_found' : ''))
if (props.scope === 'identity') flow.selectMode('identity')
// 实名认证通过后不再需要表单。实名提交只更新状态，不产生认证申请，所以申请和学习经历只在学生认证页显示。
// 状态确认前不显示实名表单，否则已实名的用户会先看到待实名的页面。
const showIdentityForm = computed(() => props.scope === 'identity' && flow.summary.value?.identity_verified === false)
const outsideRoster = ref(false)
const confirmMarketWithdrawal = ref(false)
const rosterMissing = ref(false)
const market = useMarketConsent(locale, computed(() => props.scope === 'identity' && !!flow.summary.value && session.state.value === 'member'))
const external = computed(() => outsideRoster.value || (!!flow.school.value && !flow.availableMethods.value.includes('real_name_identity_check')))
const needsMarket = computed(() => external.value || rosterMissing.value)
watch([outsideRoster, flow.selectedSchool, () => form.student_id, () => form.name, () => form.document_number], () => {
  market.accepted.value = false
  rosterMissing.value = false
}, { flush: 'sync' })
async function submitIdentity() {
  const choice = needsMarket.value ? market.choice() : undefined
  if (needsMarket.value && !choice) return
  await flow.submitIdentity(external.value, choice)
  if (['real_name_no_record', 'market_consent_required', 'market_consent_changed'].includes(flow.error.value)) {
    rosterMissing.value = !external.value
    await market.refresh()
  } else if (choice && (flow.notice.value === 'identityDone' || flow.error.value.startsWith('market_'))) {
    await market.refresh()
  }
}
async function withdrawMarket() {
  if (await market.withdraw()) {
    confirmMarketWithdrawal.value = false
    toast(t('verification.marketWithdrawn'))
  }
}
const methodDescription = computed(() => {
  const method = flow.mode.value === 'identity' ? 'real_name_identity_check' : flow.selectedMethod.value
  const configured = flow.school.value?.method_description_keys?.[method]
  if (configured?.startsWith('verification.methodDescriptions.') && te(configured)) return configured
  return method === 'real_name_identity_check' ? 'verification.methodDescriptions.real_name_identity_check' : ''
})
// Outbound school-email codes take over the card once the code has been requested.
const codeStep = computed(() => !!flow.email.value && flow.writable.value && flow.selectedMethod.value === 'student_email_outbound_otp' && flow.mode.value === 'student')
const masked = computed(() => (flow.summary.value?.identity_verified ? maskedIdentity(flow.summary.value) : undefined))

// The three steps of the student flow. An application exists from step two on; step three is
// whatever waits for something outside the form: the mail, the school's SMS, or a reviewer.
const step = flow.step
const stepNames = ['choose', 'fill', 'finish'] as const
// Someone already verified, or waiting for review, sees the outcome first and opens the steps on request.
const adding = ref(false)
const pickingSchool = ref(false)
// Applications and requests still waiting on someone are shown; finished ones are folded into the history.
const openApplicationStates = ['in_progress', 'pending_review', 'supplement_required']
const openApplications = computed(() => {
  const rows = flow.applications.value.filter(item => openApplicationStates.includes(item.state))
  const target = linkedApplication.value
  return target && !rows.some(item => item.id === target.id) ? [target, ...rows] : rows
})
const pastApplications = computed(() => flow.applications.value.filter(item => !openApplicationStates.includes(item.state) && item.id !== linkedApplication.value?.id))
const applicationCardID = (id: string) => `student-application-${id}`
watch(() => linkedApplication.value?.id, async (id) => {
  if (!id) return
  await nextTick()
  const card = document.getElementById(applicationCardID(id))
  card?.focus({ preventScroll: true })
  card?.scrollIntoView({ block: 'nearest' })
})
const openRequests = computed(() => flow.requests.value.filter((item) => item.state === 'pending'))
const pastRequests = computed(() => flow.requests.value.filter((item) => item.state !== 'pending'))
const applicationTone = (state: string) => (state === 'approved' ? 'success' : state === 'rejected' ? 'danger' : openApplicationStates.includes(state) ? 'warning' : 'neutral')
const showSteps = computed(() => props.scope === 'student' && !!flow.summary.value && (adding.value || !!flow.active.value || !['verified', 'review'].includes(flow.standing.value)))
// 认证方式切换后保留可复用的输入。离页时只检查当前步骤实际显示的字段。
const hasVisibleInput = computed(() => {
  if (showIdentityForm.value) return form.name || form.document_number || (!external.value && form.student_id)
  if (!showSteps.value) return false
  if (step.value === 2) {
    if (flow.selectedMethod.value === 'school_sso') return form.student_id || form.password
    return form.student_id || form.name
      || (flow.selectedMethod.value === 'real_name_identity_check' && form.document_number)
      || (flow.manual.value && (form.department || form.email))
  }
  return (codeStep.value && form.code) || (step.value === 3 && flow.active.value?.school_challenge?.state === 'waiting_sms' && flow.smsCode.value)
})
useLeaveGuard(() => (flow.busy.value || hasVisibleInput.value ? t('common.leaveUnsaved') : ''), { query: ['application'] })
const activeCredential = computed(() => flow.credentials.value.find((row) => row.state === 'active'))
// While the person is working through the steps, the unfinished application is the one on screen; the status does not point at it again.
const shownStanding = computed(() => (flow.active.value && flow.standing.value === 'draft' ? 'none' : flow.standing.value))
const chosen = computed(() => [flow.school.value?.name, flow.asksKind.value && flow.chooseStudy.value ? t(`verification.kinds.${flow.kind.value}`) : '', t(`verification.methods.${flow.selectedMethod.value}`)].filter(Boolean).join(' · '))

// Each step starts at its heading, for the keyboard and for screen readers.
const stepsCard = ref<HTMLElement>()
async function copyInbound(address: string) {
  try {
    await navigator.clipboard.writeText(address)
    toast(t('verification.inboundAddressCopied'))
  } catch {
    toast(t('verification.inboundCopyFailed'))
  }
}
// Scrolling follows the reduced-motion setting; an explicit smooth scroll would ignore the CSS rule.
const scrolling = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth')
const stepTitle = ref<HTMLElement>()
watch(step, async (now, before) => {
  if (now === before) return
  await nextTick()
  stepTitle.value?.focus({ preventScroll: true })
  stepsCard.value?.scrollIntoView({ block: 'nearest', behavior: scrolling() })
})
async function openSteps() {
  adding.value = true
  await nextTick()
  stepsCard.value?.scrollIntoView({ block: 'start', behavior: scrolling() })
  stepTitle.value?.focus({ preventScroll: true })
}
function closeSteps() {
  flow.backToMethod()
  adding.value = false
}
function resumeStanding() {
  const application = flow.standingApplication.value
  if (application && flow.isStudentApplication(application)) void flow.resume(application)
}
watch(() => flow.standing.value, (now, before) => { if (now === 'verified' && before !== 'verified') adding.value = false })

// Back to the page that required verification, once and only on a real change.
const router = useRouter()
const access = useAccess()
const next = computed(() => safeNext(route.query.next))
let eligible: boolean | undefined
watch(flow.summary, (value) => {
  if (!value) return
  void access.refresh()
  if (eligible === false && value.campus_eligibility && next.value) void router.replace(next.value)
  eligible = value.campus_eligibility
})

// Option labels come from provider-defined codes; an unknown code shows as-is
// only where the provider documents it as a display value (material types).
function label(prefix: string, code: string, fallback = '') {
  const key = `${prefix}.${code}`
  return te(key) ? t(key) : fallback || t('common.unknown')
}

// Older school profiles call the college field department.
const profileRows = computed(() => {
  const fields = flow.profile.value?.fields ?? {}
  const college = fields.college_name ? 'college_name' : 'department'
  return ['student_id', 'name', college].filter(key => Object.hasOwn(fields, key))
    .map(key => [key, typeof fields[key] === 'string' && fields[key] ? fields[key] : t('common.notProvided')] as const)
})
const credentialLine = (credential: { kind: string; stage: string; student_display: string }) => [credential.kind === 'unknown' ? '' : label('verification.kinds', credential.kind), credential.stage === 'unknown' ? '' : label('verification.stages', credential.stage), credential.student_display ? isolate(credential.student_display) : undefined].filter(Boolean).join(' · ')
</script>

<template>
  <MeLayout
    :title="t(scope === 'identity' ? 'verification.identityTitle' : 'verification.unified.title')"
    :description="scope === 'identity' ? undefined : t('verification.description')"
    :back="scope === 'identity' ? '/me/account' : undefined"
    :back-label="scope === 'identity' ? t('me.security') : undefined"
  >
    <template #actions>
      <button
        class="btn btn-sm btn-ghost"
        type="button"
        :disabled="flow.loading.value || flow.busy.value"
        :aria-busy="flow.loading.value || undefined"
        @click="flow.reload"
      >
        <RefreshCw aria-hidden="true" />{{ t('common.refresh') }}
      </button>
    </template>
    <VerificationRoles
      v-if="scope === 'student'"
      role="student"
    />

    <div class="stack-lg">
      <ErrorNotice
        v-if="linkedError"
        :code="linkedError"
        @retry="linked.reload"
      />
      <div
        v-if="next && flow.summary.value?.campus_eligibility"
        class="notice notice-success"
        role="status"
      >
        <span>{{ t('verification.continueReady') }}</span>
        <RouterLink
          class="btn btn-sm"
          :to="next"
        >
          {{ t('verification.continueNext') }}
        </RouterLink>
      </div>
      <p
        v-else-if="next"
        class="notice notice-info"
      >
        {{ t('verification.returnHint') }}
      </p>
      <ErrorNotice
        v-if="flow.loadError.value"
        :code="flow.loadError.value"
        @retry="flow.reload"
      />
      <p
        v-if="flow.notice.value"
        class="notice notice-success"
        role="status"
      >
        <CircleCheck
          class="notice-icon"
          aria-hidden="true"
        /><span>{{ t(`verification.notice.${flow.notice.value}`) }}</span>
      </p>

      <!-- 1. Where the person stands, and the one action that follows from it. -->
      <VerificationStatus
        v-if="scope === 'student' && (flow.summary.value || flow.loading.value)"
        :standing="shownStanding"
        :credential="activeCredential"
        :application="shownStanding === flow.standing.value ? flow.standingApplication.value : undefined"
        :school="flow.schoolName((flow.standing.value === 'verified' ? activeCredential?.school_id : flow.standingApplication.value?.school_id) ?? '')"
        :busy="flow.busy.value"
        :reminder="flow.summary.value?.next_evaluation_at ? t('verification.newcomerReminder', { time: format.dateTime(flow.summary.value.next_evaluation_at) }) : ''"
        @resume="resumeStanding"
        @profile="activeCredential && flow.showProfile(activeCredential.id)"
        @start="openSteps"
        @refresh="flow.reload"
      />
      <section
        v-else-if="scope === 'identity'"
        class="card stack-sm identity-card"
        :aria-label="t('verification.statusTitle')"
        :aria-busy="flow.loading.value"
      >
        <h2 class="small muted">
          {{ t('verification.identity') }}
        </h2>
        <StatusTag
          v-if="flow.summary.value"
          :tone="flow.summary.value.identity_verified ? 'success' : 'neutral'"
        >
          {{ t(flow.summary.value.identity_verified ? 'verification.identityVerified' : 'verification.identityMissing') }}
        </StatusTag>
        <span
          v-else
          class="skeleton-tag"
          aria-hidden="true"
        />
        <dl
          v-if="masked"
          class="identity-facts"
        >
          <div>
            <dt>{{ t('verification.identityName') }}</dt>
            <dd><bdi>{{ masked.name }}</bdi></dd>
          </div>
          <div>
            <dt>{{ t('verification.documentType') }}</dt>
            <dd>{{ t(`verification.documentTypes.${masked.type}`) }}</dd>
          </div>
          <div>
            <dt>{{ t('verification.identityNumber') }}</dt>
            <dd><bdi dir="ltr">{{ masked.number }}</bdi></dd>
          </div>
        </dl>
      </section>

      <!-- 2. The steps: choose, fill in, finish. -->
      <section
        v-if="showSteps"
        ref="stepsCard"
        class="card steps-card"
        aria-labelledby="verification-step-title"
      >
        <ol
          class="steps"
          :aria-label="t('verification.steps.label')"
        >
          <li
            v-for="(name, index) in stepNames"
            :key="name"
            :class="{ done: index + 1 < step, current: index + 1 === step }"
            :aria-current="index + 1 === step ? 'step' : undefined"
          >
            <span
              class="step-dot"
              aria-hidden="true"
            >{{ index + 1 < step ? '' : format.number(index + 1) }}</span><span class="step-name">{{ t(`verification.steps.${name}`) }}</span>
          </li>
        </ol>
        <h2
          id="verification-step-title"
          ref="stepTitle"
          class="step-title"
          tabindex="-1"
        >
          {{ t(step === 1 ? 'verification.start' : codeStep ? 'verification.emailStep.title' : `verification.steps.${stepNames[step - 1]}`) }}
        </h2>

        <p
          v-if="!flow.schools.value.length && !flow.loading.value"
          key="none"
          class="empty"
        >
          {{ t('verification.noSchools') }}
        </p>

        <form
          v-else-if="step === 1"
          key="choose"
          class="stack step-body"
          @submit.prevent="flow.start()"
        >
          <!-- One school needs no search box; the picker opens on request. -->
          <div
            v-if="flow.school.value && !pickingSchool"
            class="school-line"
          >
            <span class="field-label">{{ t('verification.school') }}</span>
            <b>{{ flow.school.value.name }}</b>
            <button
              class="btn btn-sm btn-ghost"
              type="button"
              :disabled="flow.busy.value"
              @click="pickingSchool = true"
            >
              {{ t('verification.changeSchool') }}
            </button>
          </div>
          <SchoolPicker
            v-else
            :model-value="flow.selectedSchool.value"
            :schools="flow.schools.value"
            :disabled="flow.busy.value"
            @select="(school) => { flow.selectSchool(school); pickingSchool = false }"
          />
          <MethodPicker
            :kinds="flow.kindChoices.value"
            :kind="flow.kind.value"
            :methods="flow.availableMethods.value"
            :method="flow.selectedMethod.value"
            :allowed="flow.methodAllowed"
            :disabled="flow.busy.value"
            @kind="flow.chooseKind"
            @method="flow.chooseMethod"
          />
          <label
            v-if="flow.chooseStage.value"
            class="field stage-field"
          >
            <span class="field-label">{{ t('verification.stage') }}</span>
            <AppSelect
              v-model="flow.stage.value"
              :body-lock="false"
              class="select"
              :disabled="flow.busy.value"
            >
              <option
                v-for="item in stages"
                :key="item"
                :value="item"
              >{{ t(`verification.stages.${item}`) }}</option>
            </AppSelect>
          </label>
          <div class="terms">
            <p
              v-if="methodDescription"
              class="small"
            >
              {{ t(methodDescription) }}
            </p>
            <p
              v-if="flow.school.value?.profile_schema === 'bit.v1' && flow.selectedMethod.value === 'school_sso'"
              class="small"
            >
              {{ t('verification.bitPrivacy') }}
            </p>
            <p class="small muted">
              {{ t('verification.privacy') }}
            </p>
            <label class="check">
              <input
                v-model="flow.consent.value"
                type="checkbox"
                :disabled="flow.busy.value"
                required
              >
              <span>{{ t('verification.consent') }}</span>
            </label>
          </div>
          <CheckGate
            :checking="flow.checking.value"
            :remaining="cooldownSeconds"
          />
          <ActionError :code="flow.errorTarget.value === 'form' ? shownError : ''" />
          <div class="form-actions">
            <button
              class="btn btn-primary"
              type="submit"
              :disabled="flow.busy.value || !flow.school.value || !flow.consent.value || !flow.availableMethods.value.length || !flow.methodAllowed(flow.selectedMethod.value)"
              :aria-busy="flow.busy.value || undefined"
            >
              {{ t('verification.continue') }}
            </button>
            <button
              v-if="adding && ['verified', 'review'].includes(flow.standing.value)"
              class="btn btn-ghost"
              type="button"
              :disabled="flow.busy.value"
              @click="closeSteps"
            >
              {{ t('common.cancel') }}
            </button>
          </div>
        </form>

        <form
          v-else-if="step === 2"
          key="fill"
          class="stack step-body verification-form"
          @submit.prevent="flow.submit()"
        >
          <p class="chosen">
            {{ chosen }}
          </p>
          <!-- A school login that failed, was cancelled or expired leaves the application open for another try. -->
          <p
            v-if="flow.active.value?.school_challenge && ['failed', 'cancelled', 'expired'].includes(flow.active.value.school_challenge.state)"
            class="notice notice-warning stack-sm"
            role="status"
          >
            <span>{{ label('verification.schoolStates', flow.active.value.school_challenge.state) }}</span>
            <span v-if="flow.active.value.school_challenge.code">{{ label('verification.schoolErrors', flow.active.value.school_challenge.code) }}</span>
          </p>
          <div class="form-grid">
            <label class="field">
              <span class="field-label">{{ t('verification.studentId') }}</span>
              <input
                v-model.trim="form.student_id"
                class="input"
                autocomplete="off"
                maxlength="64"
                required
                :disabled="flow.busy.value"
              >
            </label>
            <label
              v-if="flow.selectedMethod.value !== 'school_sso'"
              class="field"
            >
              <span class="field-label">{{ t('verification.name') }}</span>
              <input
                v-model.trim="form.name"
                class="input"
                autocomplete="name"
                maxlength="100"
                required
                :disabled="flow.busy.value"
              >
            </label>
            <label
              v-if="flow.selectedMethod.value === 'real_name_identity_check'"
              class="field"
            >
              <span class="field-label">{{ t('verification.document') }}</span>
              <input
                v-model.trim="form.document_number"
                class="input"
                autocomplete="off"
                maxlength="32"
                required
                :disabled="flow.busy.value"
              >
            </label>
            <label
              v-if="flow.selectedMethod.value === 'school_sso'"
              class="field"
            >
              <span class="field-label">{{ t('verification.password') }}</span>
              <input
                v-model="form.password"
                class="input"
                type="password"
                autocomplete="off"
                maxlength="256"
                required
                :disabled="flow.busy.value"
              >
            </label>
            <template v-if="flow.manual.value">
              <label class="field">
                <span class="field-label">{{ t('verification.department') }}</span>
                <input
                  v-model.trim="form.department"
                  class="input"
                  maxlength="100"
                  required
                  :disabled="flow.busy.value"
                >
              </label>
              <label class="field">
                <span class="field-label">{{ t('verification.contactEmail') }}</span>
                <input
                  v-model.trim="form.email"
                  class="input"
                  type="email"
                  maxlength="254"
                  required
                  :disabled="flow.busy.value"
                >
              </label>
              <label class="field">
                <span class="field-label">{{ t('verification.materialType') }}</span>
                <AppSelect
                  v-model="form.material_type"
                  :body-lock="false"
                  class="select"
                  required
                  :disabled="flow.busy.value"
                >
                  <option
                    v-for="type in flow.school.value?.material_types"
                    :key="type"
                    :value="type"
                  >{{ label('verification.materialTypes', type, type) }}</option>
                </AppSelect>
              </label>
            </template>
          </div>
          <p
            v-if="methodDescription"
            class="small muted"
          >
            {{ t(methodDescription) }}
          </p>

          <div
            v-if="flow.manual.value && flow.active.value"
            class="stack-sm"
          >
            <CameraCapture
              :key="flow.active.value.id"
              :application-id="flow.active.value.id"
              :existing-ids="flow.materials.value.map((item) => item.id)"
              @captured="flow.captured"
            />
            <p class="small">
              {{ t('verification.materials', { count: format.number(flow.materials.value.length) }) }}
            </p>
            <ul class="list-plain">
              <li
                v-for="(material, index) in flow.materials.value"
                :key="material.id"
                class="row"
              >
                <MaterialThumb
                  :material="material"
                  :alt="t('verification.photo', { index: format.number(index + 1) })"
                />
                <span>{{ t('verification.photo', { index: format.number(index + 1) }) }}</span>
                <button
                  class="btn btn-sm btn-ghost"
                  type="button"
                  :disabled="flow.busy.value"
                  @click="flow.removeMaterial(material.id)"
                >
                  {{ t('common.remove') }}
                </button>
              </li>
            </ul>
          </div>

          <CheckGate
            :checking="flow.checking.value"
            :remaining="cooldownSeconds"
          />
          <ActionError :code="flow.errorTarget.value === 'form' ? shownError : ''">
            <button
              v-if="canChangeToManual"
              class="btn btn-sm"
              type="button"
              @click="changeToManual"
            >
              {{ t('verification.methods.manual_material_review') }}
            </button>
          </ActionError>
          <div
            v-if="!flow.transferAsking.value"
            class="form-actions"
          >
            <button
              class="btn btn-primary"
              type="submit"
              :disabled="flow.busy.value || cooldownSeconds > 0 || (flow.manual.value && !flow.materials.value.length)"
              :aria-busy="flow.busy.value || undefined"
            >
              {{ t(flow.transferRetry.value ? 'common.retry' : flow.emailMethod.value ? 'verification.createChallenge' : 'verification.submit') }}
            </button>
            <button
              class="btn btn-ghost"
              type="button"
              :disabled="flow.busy.value"
              @click="flow.backToMethod"
            >
              {{ t('verification.back') }}
            </button>
          </div>
        </form>

        <div
          v-else
          key="finish"
          class="stack step-body"
        >
          <EmailCodeStep
            v-if="codeStep && flow.email.value"
            v-model:code="form.code"
            :challenge="flow.email.value"
            :sent-at="flow.emailSentAt.value"
            :retry-resend="flow.transferRetry.value"
            :busy="flow.busy.value"
            :error="flow.errorTarget.value === 'email' || flow.errorTarget.value === 'form' ? shownError : ''"
            @confirm="flow.confirmEmail"
            @resend="flow.resendEmail"
            @back="flow.backToMethod"
          />
          <section
            v-if="flow.active.value?.school_challenge"
            class="notice notice-info stack"
            aria-live="polite"
          >
            <div class="stack-sm">
              <h3>{{ t('verification.schoolProgress') }}</h3>
              <p>{{ label('verification.schoolStates', flow.active.value.school_challenge.state) }}</p>
              <p v-if="flow.active.value.school_challenge.code">
                {{ label('verification.schoolErrors', flow.active.value.school_challenge.code) }}
              </p>
              <p class="subtle">
                {{ t('verification.expiresAt', { time: format.dateTime(flow.active.value.school_challenge.expires_at) }) }}
              </p>
            </div>
            <ActionError :code="flow.errorTarget.value === 'school' ? flow.error.value : ''" />
            <form
              v-if="flow.active.value.school_challenge.state === 'waiting_sms'"
              class="stack-sm"
              @submit.prevent="flow.continueSchool('submit_sms')"
            >
              <p class="small">
                {{ t('verification.schoolSmsHelp', { phone: isolate(flow.active.value.school_challenge.masked_phone) }) }}
              </p>
              <div class="row">
                <label class="field">
                  <span class="field-label">{{ t('verification.schoolSms') }}</span>
                  <input
                    v-model="flow.smsCode.value"
                    class="input"
                    inputmode="numeric"
                    autocomplete="one-time-code"
                    pattern="[0-9]{4,8}"
                    maxlength="8"
                    required
                    :disabled="flow.busy.value"
                  >
                </label>
                <button
                  class="btn btn-primary"
                  :disabled="flow.busy.value"
                >
                  {{ t('common.confirm') }}
                </button>
              </div>
            </form>
            <button
              v-if="flow.schoolPending.value"
              class="btn btn-sm"
              type="button"
              :disabled="flow.busy.value"
              @click="flow.continueSchool('cancel')"
            >
              {{ t('verification.cancelSchool') }}
            </button>
          </section>
          <template v-if="flow.active.value && !codeStep">
            <div
              class="notice"
              role="status"
            >
              <span>{{ t('verification.applicationState', { state: label('verification.states', flow.active.value.state) }) }}</span>
              <span
                v-if="flow.active.value.review_note"
                class="small"
              >{{ flow.active.value.review_note }}</span>
              <span
                v-if="flow.active.value.qualification_expires_at"
                class="subtle"
              >{{ t('verification.expiresAt', { time: format.dateTime(flow.active.value.qualification_expires_at) }) }}</span>
            </div>
            <CheckGate
              :checking="flow.checking.value"
              :remaining="cooldownSeconds"
            />
            <ActionError :code="flow.errorTarget.value === 'form' ? shownError : ''" />
            <div class="form-actions">
              <button
                class="btn"
                type="button"
                :disabled="flow.busy.value"
                @click="flow.refreshApplication"
              >
                {{ t('verification.refreshStatus') }}
              </button>
              <button
                v-if="!flow.schoolPending.value"
                class="btn btn-ghost"
                type="button"
                :disabled="flow.busy.value"
                @click="closeSteps"
              >
                {{ t('common.close') }}
              </button>
            </div>
          </template>
          <section
            v-if="flow.email.value && flow.writable.value && flow.selectedMethod.value === 'student_email_inbound_challenge'"
            class="notice notice-info stack"
          >
            <p><bdi dir="ltr">{{ flow.email.value.masked_email }}</bdi> · {{ label('verification.states', flow.email.value.state) }}</p>
            <p class="subtle">
              {{ t('verification.expiresAt', { time: format.dateTime(flow.email.value.expires_at) }) }}
            </p>
            <p class="small">
              {{ t('verification.inboundHelp') }}
            </p>
            <div class="row">
              <code class="mono">{{ flow.email.value.target_address }}</code>
              <button
                class="btn btn-sm"
                type="button"
                @click="copyInbound(flow.email.value.target_address)"
              >
                <Copy aria-hidden="true" />{{ t('verification.copyInboundAddress') }}
              </button>
            </div>
          </section>
        </div>
        <EmailTransferNotice
          v-if="flow.transferAsking.value && flow.transfer.value"
          :status="flow.transfer.value"
          :changed="flow.transferChanged.value"
          :busy="flow.busy.value || cooldownSeconds > 0"
          :can-agree="!!form.student_id && !!form.name"
          @agree="flow.agreeTransfer"
          @back="flow.backToMethod"
        />
      </section>
      <button
        v-else-if="scope === 'student' && flow.summary.value"
        class="btn another"
        type="button"
        @click="openSteps"
      >
        {{ t('verification.status.startAnother') }}
      </button>

      <!-- Real-name verification keeps its single form. -->
      <section
        v-if="showIdentityForm"
        class="card stack"
      >
        <h2>{{ t('verification.start') }}</h2>
        <label class="check">
          <input
            v-model="outsideRoster"
            type="checkbox"
            :disabled="flow.busy.value"
          >
          <span>{{ t('verification.outsideRoster') }}</span>
        </label>
        <p
          v-if="!outsideRoster && !flow.loading.value && !flow.schools.value.length"
          class="empty"
        >
          {{ t('verification.noSchools') }}
        </p>
        <form
          v-else
          class="stack verification-form"
          @submit.prevent="submitIdentity"
        >
          <SchoolPicker
            v-if="!outsideRoster"
            :model-value="flow.selectedSchool.value"
            :schools="flow.schools.value"
            :disabled="flow.busy.value"
            @select="flow.selectSchool"
          />
          <p
            v-if="!external && !flow.availableMethods.value.includes('real_name_identity_check')"
            class="notice notice-warning small"
          >
            {{ t('errors.method_unavailable') }}
          </p>
          <p
            v-if="methodDescription && !external"
            class="small muted"
          >
            {{ t(methodDescription) }}
          </p>
          <p class="small muted">
            {{ t('verification.privacy') }}
          </p>
          <label
            v-if="!external"
            class="check"
          >
            <input
              v-model="flow.consent.value"
              type="checkbox"
              :disabled="flow.busy.value"
              required
            >
            <span>{{ t('verification.consent') }}</span>
          </label>
          <div class="form-grid">
            <label
              v-if="!external"
              class="field"
            >
              <span class="field-label">{{ t('verification.studentId') }}</span>
              <input
                v-model.trim="form.student_id"
                class="input"
                autocomplete="off"
                maxlength="64"
                required
                :disabled="flow.busy.value"
              >
            </label>
            <label class="field">
              <span class="field-label">{{ t('verification.name') }}</span>
              <input
                v-model.trim="form.name"
                class="input"
                autocomplete="name"
                maxlength="100"
                required
                :disabled="flow.busy.value"
              >
            </label>
            <label class="field">
              <span class="field-label">{{ t('verification.document') }}</span>
              <input
                v-model.trim="form.document_number"
                class="input"
                autocomplete="off"
                maxlength="32"
                required
                :disabled="flow.busy.value"
              >
            </label>
          </div>
          <div
            v-if="needsMarket"
            class="stack-sm"
            aria-live="polite"
          >
            <p v-if="market.notice.status.value === 'loading'">
              {{ t('common.loading') }}
            </p>
            <template v-else-if="market.notice.status.value === 'error'">
              <ActionError :code="market.notice.error.value" />
              <button
                class="btn"
                type="button"
                @click="market.refresh"
              >
                {{ t('common.retry') }}
              </button>
            </template>
            <template v-else-if="market.notice.data.value?.available">
              <p
                class="market-notice"
                :lang="market.notice.data.value.locale"
              >
                {{ market.notice.data.value.text }}
              </p>
              <label class="check">
                <input
                  v-model="market.accepted.value"
                  type="checkbox"
                  required
                  :disabled="flow.busy.value || market.withdrawing.value"
                >
                <span>{{ t('verification.agreeMarket') }}</span>
              </label>
            </template>
            <p v-else-if="market.notice.status.value === 'ready'">
              {{ t('errors.online_identity_unsupported') }}
            </p>
          </div>
          <CheckGate
            :checking="flow.checking.value"
            :remaining="cooldownSeconds"
          />
          <ActionError :code="flow.errorTarget.value === 'form' ? (rosterMissing && shownError === 'market_consent_required' ? 'real_name_no_record' : shownError) : ''">
            <span v-if="flow.marketRetryAt.value"> {{ t('verification.marketRetryAt', { time: format.dateTime(flow.marketRetryAt.value) }) }}</span>
          </ActionError>
          <div class="form-actions">
            <button
              class="btn btn-primary"
              type="submit"
              :disabled="flow.busy.value || cooldownSeconds > 0 || (!external && (!flow.consent.value || !flow.availableMethods.value.includes('real_name_identity_check'))) || (needsMarket && !market.choice())"
              :aria-busy="flow.busy.value || undefined"
            >
              {{ t('verification.submit') }}
            </button>
          </div>
        </form>
      </section>
      <section
        v-if="scope === 'identity' && market.notice.data.value?.state.active"
        class="card stack-sm"
      >
        <p
          v-if="market.notice.data.value.state.consented_at"
          class="muted small"
        >
          {{ t('verification.marketAccepted', { version: market.notice.data.value.version, time: format.dateTime(market.notice.data.value.state.consented_at) }) }}
        </p>
        <button
          type="button"
          class="btn btn-sm"
          :disabled="market.withdrawing.value || flow.busy.value"
          @click="confirmMarketWithdrawal = true"
        >
          {{ t('verification.withdrawMarket') }}
        </button>
        <ConfirmDialog
          :open="confirmMarketWithdrawal"
          :title="t('verification.withdrawMarket')"
          :message="t('verification.marketWithdrawConfirm')"
          :confirm-label="t('verification.withdrawMarket')"
          :busy="market.withdrawing.value"
          :error="market.withdrawalError.value"
          @confirm="withdrawMarket"
          @retry="withdrawMarket"
          @cancel="confirmMarketWithdrawal = false"
        />
      </section>
      <div
        v-if="scope === 'identity' && flow.summary.value?.identity_verified && market.notice.status.value === 'error'"
        class="stack-sm"
      >
        <ActionError :code="market.notice.error.value" />
        <button
          type="button"
          class="btn"
          @click="market.refresh"
        >
          {{ t('common.retry') }}
        </button>
      </div>
      <!-- School data authorization has its own page; this row shows whether it is on. -->
      <SchoolDataEntry v-if="scope === 'student' && flow.summary.value" />
      <!-- 3. Records: what has been verified, and what was asked for. Empty lists are left out. -->
      <section
        v-if="scope === 'student' && flow.credentials.value.length"
        class="section"
        aria-labelledby="verification-experiences"
      >
        <div class="section-head">
          <h2
            id="verification-experiences"
            class="d-title"
          >
            {{ t('verification.experiences') }}
          </h2>
        </div>
        <p class="small muted">
          {{ t('verification.validityHelp') }}
        </p>
        <ul class="list">
          <li
            v-for="credential in flow.credentials.value"
            :key="credential.id"
            class="card stack-sm"
          >
            <div class="row-between">
              <h3>{{ flow.schoolName(credential.school_id) || t('common.unknown') }}</h3>
              <StatusTag :tone="credential.state === 'active' ? 'success' : 'neutral'">
                {{ label('verification.states', credential.state) }}
              </StatusTag>
            </div>
            <p class="small">
              {{ credentialLine(credential) }}
            </p>
            <p class="subtle">
              {{ credential.expires_at ? t('verification.expiresAt', { time: format.dateTime(credential.expires_at) }) : t('verification.permanent') }}
            </p>
            <div
              v-if="credential.state !== 'deleted'"
              class="row"
            >
              <button
                class="btn btn-sm"
                type="button"
                :disabled="flow.busy.value"
                @click="flow.showProfile(credential.id)"
              >
                {{ t('verification.viewProfile') }}
              </button>
              <button
                v-if="credential.state === 'active'"
                class="btn btn-sm btn-ghost"
                type="button"
                @click="removal.id = credential.id; removal.kind = 'revoke'"
              >
                {{ t('verification.requestRevoke') }}
              </button>
              <button
                class="btn btn-sm btn-ghost"
                type="button"
                @click="removal.id = credential.id; removal.kind = 'delete'"
              >
                {{ t('verification.requestDelete') }}
              </button>
            </div>
            <form
              v-if="removal.id === credential.id"
              class="stack-sm"
              @submit.prevent="flow.requestRemoval"
            >
              <p class="small muted">
                {{ t('verification.removalHelp') }}
              </p>
              <label class="field">
                <span class="field-label">{{ t(removal.kind === 'revoke' ? 'verification.revokeReason' : 'verification.deleteReason') }}</span>
                <textarea
                  v-model.trim="removal.reason"
                  class="textarea"
                  maxlength="500"
                  required
                />
              </label>
              <ActionError :code="flow.errorTarget.value === 'removal' ? flow.error.value : ''" />
              <div class="row">
                <button
                  class="btn btn-sm btn-primary"
                  :disabled="flow.busy.value"
                >
                  {{ t('common.submit') }}
                </button>
                <button
                  class="btn btn-sm"
                  type="button"
                  @click="removal.id = ''"
                >
                  {{ t('common.cancel') }}
                </button>
              </div>
            </form>
            <!-- A failed profile request is reported under the credential it was asked for, and nowhere else. -->
            <ActionError :code="flow.errorTarget.value === 'profile' && flow.profileRequestId.value === credential.id ? flow.error.value : ''" />
            <!-- The school profile opens under the credential it belongs to. -->
            <section
              v-if="flow.profile.value && flow.profileCredential.value?.id === credential.id"
              class="profile"
              :aria-labelledby="`verification-profile-${credential.id}`"
            >
              <div class="row-between">
                <h3
                  :id="`verification-profile-${credential.id}`"
                  class="d-title"
                >
                  {{ t('verification.profileTitle') }}
                </h3>
                <button
                  class="btn btn-sm btn-ghost"
                  type="button"
                  @click="flow.profile.value = undefined"
                >
                  {{ t('common.close') }}
                </button>
              </div>
              <p
                v-if="flow.profile.value.data_status === 'unavailable' || !profileRows.length"
                class="small"
              >
                {{ t('verification.profileStatus.unavailable') }}
              </p>
              <dl class="facts">
                <div
                  v-for="[field, value] in profileRows"
                  :key="field"
                  :data-profile-field="field"
                >
                  <dt>
                    {{ label('verification.profileFields', field) }}
                  </dt>
                  <dd>{{ value }}</dd>
                </div>
              </dl>
              <p class="subtle">
                <time :datetime="credential.verified_at">{{ t('verification.verifiedAt', { time: format.dateTime(credential.verified_at) }) }}</time>
              </p>
            </section>
          </li>
        </ul>
        <ActionError :code="flow.errorTarget.value === 'credentials' ? flow.error.value : ''" />
        <button
          v-if="flow.cursors.credentials"
          class="btn"
          type="button"
          :disabled="flow.busy.value"
          @click="flow.loadMore('credentials')"
        >
          {{ t('common.loadMore') }}
        </button>
      </section>

      <section
        v-if="scope === 'student' && openApplications.length"
        class="section"
        aria-labelledby="verification-applications"
      >
        <h2
          id="verification-applications"
          class="d-title"
        >
          {{ t('verification.applications') }}
        </h2>
        <ul class="list applications">
          <li
            v-for="application in openApplications"
            :id="applicationCardID(application.id)"
            :key="application.id"
            class="card row-between"
            tabindex="-1"
          >
            <div class="stack-sm">
              <span class="row"><strong>{{ flow.schoolName(application.school_id) || t('common.unknown') }}</strong><StatusTag :tone="applicationTone(application.state)">{{ label('verification.states', application.state) }}</StatusTag></span>
              <span class="small">{{ t(`verification.methods.${application.method}`) }}</span>
              <span
                v-if="application.review_note"
                class="small muted"
              >{{ application.review_note }}</span>
              <span class="subtle">{{ format.dateTime(application.updated_at) }}</span>
            </div>
            <button
              v-if="flow.isStudentApplication(application) && ['in_progress', 'supplement_required'].includes(application.state) && flow.active.value?.id !== application.id"
              class="btn btn-sm"
              type="button"
              :disabled="flow.busy.value"
              @click="flow.isStudentApplication(application) && flow.resume(application)"
            >
              {{ t('verification.continue') }}
            </button>
          </li>
        </ul>
      </section>

      <section
        v-if="scope === 'student' && openRequests.length"
        class="section"
        aria-labelledby="verification-requests"
      >
        <h2
          id="verification-requests"
          class="d-title"
        >
          {{ t('verification.requests') }}
        </h2>
        <ul class="list">
          <li
            v-for="request in openRequests"
            :key="request.id"
            class="card stack-sm"
          >
            <div class="row-between">
              <strong>{{ flow.schoolName(request.school_id) || t('common.unknown') }} · {{ t(request.kind === 'revoke' ? 'verification.requestRevoke' : 'verification.requestDelete') }}</strong>
              <StatusTag tone="warning">
                {{ label('verification.states', request.state) }}
              </StatusTag>
            </div>
            <p class="small">
              {{ request.reason }}
            </p>
          </li>
        </ul>
      </section>

      <!-- Finished applications and requests stay available but folded, one line each. -->
      <CollapseSection
        v-if="scope === 'student' && (pastApplications.length || pastRequests.length || flow.cursors.applications || flow.cursors.requests)"
        :label="t('verification.history', { count: format.number(pastApplications.length + pastRequests.length) })"
      >
        <ul class="card history">
          <li
            v-for="application in pastApplications"
            :key="application.id"
          >
            <span class="history-main">
              <strong>{{ t(`verification.methods.${application.method}`) }}</strong>
              <span class="subtle">{{ flow.schoolName(application.school_id) || t('common.unknown') }} · {{ format.dateTime(application.updated_at) }}</span>
              <span
                v-if="application.review_note"
                class="small muted"
              >{{ application.review_note }}</span>
            </span>
            <StatusTag :tone="applicationTone(application.state)">
              {{ label('verification.states', application.state) }}
            </StatusTag>
          </li>
          <li
            v-for="request in pastRequests"
            :key="request.id"
          >
            <span class="history-main">
              <strong>{{ t(request.kind === 'revoke' ? 'verification.requestRevoke' : 'verification.requestDelete') }}</strong>
              <span class="subtle">{{ flow.schoolName(request.school_id) || t('common.unknown') }} · {{ request.reason }}</span>
              <span
                v-if="request.note"
                class="small muted"
              >{{ request.note }}</span>
            </span>
            <StatusTag :tone="request.state === 'approved' ? 'success' : request.state === 'rejected' ? 'danger' : 'neutral'">
              {{ label('verification.states', request.state) }}
            </StatusTag>
          </li>
        </ul>
        <ActionError :code="['applications', 'requests'].includes(flow.errorTarget.value) ? flow.error.value : ''" />
        <div
          v-if="flow.cursors.applications || flow.cursors.requests"
          class="row"
        >
          <button
            class="btn btn-sm"
            type="button"
            :disabled="flow.busy.value"
            @click="flow.cursors.applications ? flow.loadMore('applications') : flow.loadMore('requests')"
          >
            {{ t('common.loadMore') }}
          </button>
        </div>
      </CollapseSection>
    </div>
  </MeLayout>
</template>

<style scoped>
.notice-icon { flex: none; width: 1.125rem; height: 1.125rem; }
.notice:has(> .notice-icon) { justify-content: flex-start; }
.steps-card { display: grid; gap: 1rem; padding: clamp(1.125rem, 2vw, 1.5rem); scroll-margin-block-start: calc(var(--nav-height) + 1rem); }
/* Three numbered steps on one line; the current one is filled, finished ones carry a tick. */
.steps { display: flex; align-items: center; gap: .5rem; min-width: 0; color: var(--label-3); font-size: .8125rem; }
.steps li { display: flex; align-items: center; gap: .375rem; min-width: 0; }
.steps li + li::before { content: ""; flex: none; width: clamp(.75rem, 4vw, 2.5rem); height: 1.5px; margin-inline-end: .125rem; border-radius: 1px; background: var(--fill-strong); transition: background-color .3s; }
.steps li.done + li::before, .steps li.current::before { background: var(--accent-fill); }
.step-dot { flex: none; display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: var(--fill); color: var(--label-2); font-size: .75rem; font-weight: 650; font-variant-numeric: tabular-nums; transition: background-color .3s, color .3s; }
.steps .current { color: var(--label); font-weight: 600; }
.steps .current .step-dot { background: var(--button-fill); color: var(--on-accent); }
.steps .done .step-dot { background: var(--accent-soft) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14' fill='none' stroke='%232d5bff' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3 7.5 2.8 2.8L11 4.5'/%3E%3C/svg%3E") center / 13px no-repeat; }
.step-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.step-title { font-size: clamp(1.25rem, 1.1rem + .6vw, 1.5rem); }
.step-title:focus { outline: none; }
/* Each step fades in as it replaces the previous one. A CSS animation needs no script timing, so it also plays in tests that control the clock. */
.step-body { gap: 1.125rem; animation: step-in .26s var(--ease-out); }
@keyframes step-in { from { opacity: 0; transform: translateY(8px); } }
.school-line { display: flex; flex-wrap: wrap; align-items: center; gap: .375rem .75rem; }
.school-line b { font-weight: 600; }
.stage-field { max-width: 16rem; }
/* What is being agreed to sits in one quiet block right above the agreement itself. */
.terms { display: grid; gap: .5rem; padding: .875rem 1rem; border-radius: var(--radius); background: var(--fill); }
.terms .check { margin-block-start: .25rem; font-weight: 500; }
.chosen { justify-self: start; padding: .25rem .75rem; border-radius: var(--pill); background: var(--accent-soft); color: var(--accent); font-size: .875rem; font-weight: 550; overflow-wrap: anywhere; }
.another { justify-self: start; }
.profile { display: grid; gap: .75rem; margin-block-start: .25rem; padding: 1rem; border-radius: var(--radius); background: var(--fill); animation: panel-in .2s var(--ease-out); }
.profile .facts { grid-template-columns: repeat(auto-fill, minmax(min(100%, 9rem), 1fr)); }
.applications .card { padding-block: .875rem; }
.history { display: grid; padding: 0; overflow: hidden; }
.history li { display: flex; align-items: center; justify-content: space-between; gap: .75rem; padding: .75rem 1rem; }
.history li + li { border-block-start: 1px solid var(--separator); }
.history-main { display: grid; gap: .125rem; min-width: 0; overflow-wrap: anywhere; }
@media (max-width: 640px) {
  .step-name { display: none; }
  .steps .current .step-name { display: inline; }
  .form-actions .btn { flex: 1 1 auto; }
}
</style>

<style scoped>
.market-notice { white-space: pre-line; overflow-wrap: anywhere; }
</style>
