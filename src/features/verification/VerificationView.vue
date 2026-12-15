<script setup lang="ts">
import VerificationForm from './VerificationForm.vue'
import VerificationFinish from './VerificationFinish.vue'
import ActionError from './ActionError.vue'
import CheckGate from './CheckGate.vue'
import EmailTransferNotice from './EmailTransferNotice.vue'
import AppSelect from '../../shared/ui/AppSelect.vue'
import { CircleCheck, RefreshCw } from 'lucide-vue-next'
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useFormat } from '../../app/i18n'
import { useNow } from '../../shared/composables/clock'
import { useScopedQuery } from '../../shared/composables/async'
import { queryKeys, staleTimes } from '../../shared/query'
import { useLeaveGuard } from '../../shared/composables/leave'
import { useSession } from '../../shared/session'
import VerificationRecords from './VerificationRecords.vue'
import ErrorNotice from '../../shared/ui/ErrorNotice.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import { safeNext, useAccess } from '../account/access'
import MeLayout from '../account/MeLayout.vue'
import { maskedIdentity, stages, useVerification } from './api'
import MethodPicker from './MethodPicker.vue'
import SchoolDataEntry from './SchoolDataEntry.vue'
import SchoolPicker from './SchoolPicker.vue'
import VerificationRoles from './VerificationRoles.vue'
import VerificationStatus from './VerificationStatus.vue'
import { useVerificationFlow } from './flow'
import { useIdentityChoice } from './identityChoice'
import IdentityVerification from './IdentityVerification.vue'
import { useMarketConsent } from './market-consent'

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
const { form } = flow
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
const market = useMarketConsent(locale, computed(() => props.scope === 'identity' && !!flow.summary.value && session.state.value === 'member'))
const { outsideRoster, rosterMissing } = useIdentityChoice(flow.selectedSchool, form, market.accepted)
const external = computed(() => outsideRoster.value || (!!flow.school.value && !flow.availableMethods.value.includes('real_name_identity_check')))
const needsMarket = computed(() => external.value || rosterMissing.value)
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

// Each step starts at its heading, for the keyboard and for screen readers.
const stepsCard = ref<HTMLElement>()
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
      <div
        v-if="flow.checkUncertain.value"
        class="notice notice-warning"
        role="alert"
      >
        <span>{{ t('verification.checkUnknown') }}</span>
        <button
          class="btn btn-sm"
          type="button"
          :disabled="flow.loading.value || flow.busy.value"
          @click="flow.reload"
        >
          {{ t('verification.refreshStatus') }}
        </button>
      </div>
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

        <VerificationForm
          v-else-if="step === 2"
          :flow="flow"
          :label="label"
          :shown-error="shownError"
          :cooldown-seconds="cooldownSeconds"
          :method-description="methodDescription"
        />
        <VerificationFinish
          v-else
          :flow="flow"
          :label="label"
          :shown-error="shownError"
          :cooldown-seconds="cooldownSeconds"
          :code-step="codeStep"
          @close="closeSteps"
        />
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

      <IdentityVerification
        v-if="scope === 'identity'"
        v-model:outside-roster="outsideRoster"
        v-model:roster-missing="rosterMissing"
        :flow="flow"
        :market="market"
        :external="external"
        :show-identity-form="showIdentityForm"
        :needs-market="needsMarket"
        :method-description="methodDescription"
        :shown-error="shownError"
        :cooldown-seconds="cooldownSeconds"
      />
      <!-- School data authorization has its own page; this row shows whether it is on. -->
      <SchoolDataEntry v-if="scope === 'student' && flow.summary.value" />
      <VerificationRecords
        v-if="scope === 'student'"
        :flow="flow"
        :linked-application="linkedApplication"
        :label="label"
      />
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
.another { justify-self: start; }
@media (max-width: 640px) {
  .step-name { display: none; }
  .steps .current .step-name { display: inline; }
  .form-actions .btn { flex: 1 1 auto; }
}
</style>
