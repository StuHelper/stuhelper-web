<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue'
import type { Result } from './api'
import { useReviewDraft, type ReviewEditorProps } from './reviewDraft'
import { useReviewFaq } from './reviewFaq'
import DraftConflict from './DraftConflict.vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { useSession } from '../../shared/session'
import AsyncState from '../../shared/ui/AsyncState.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import AppSelect from '../../shared/ui/AppSelect.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import { CircleHelp, ShieldCheck } from 'lucide-vue-next'
import FaqReadingDialog from './FaqReadingDialog.vue'
import ChoiceGroup from './ChoiceGroup.vue'
import EnrollmentBadge from './EnrollmentBadge.vue'
import GradeInput from './GradeInput.vue'
import RatingInput from './RatingInput.vue'
import { useWritingPresence } from './writing'
import { assessmentMethods } from './assessment'

/**
 * Write a course review, a mentor review or a reply. The server's composer
 * reports the current eligibility, the terms in which the course ran, the public
 * teachers of the chosen term and the discussion identity; the page only presents them.
 * Under an active school data authorization the composer marks the terms and teachers
 * from the author's own enrollment, which the page highlights. Several teachers may be
 * chosen, or none.
 */
const props = withDefaults(defineProps<ReviewEditorProps>(), {
  parentId: undefined, draft: undefined, initialTermId: undefined, initialTeacherIds: undefined,
  leaveQuery: undefined, inline: false, placeholder: undefined,
})
const emit = defineEmits<{ submitted: [result: Result]; cancel: [] }>()
// A full review form hides the shell's global write entries; an inline reply editor does not.
if (!props.inline && !props.parentId) useWritingPresence()
const { t } = useI18n()
const format = useFormat()
const session = useSession()
const {
  options,
  write, textOnly, withdrawn, title, body, term, teachers, grade, assessmentMethod, gradeIncomplete,
  signed, ratings, disclosures, draftId, expires, success, latest, latestError, identity, locked,
  disclosureOptions, canPublish, missing, remaining, submit, retry, loadLatest, useLatest, keepMine, cancel,
} = useReviewDraft(props, result => emit('submitted', result), () => emit('cancel'))
const {
  schoolData, enrollmentNote, context, composer, showEligibility, termChoices,
  teacherChoices, teachersReady, teacherPlaceholder, marksShown,
} = options
const { form, faqOpen, faqForPublish, faqConfirmed, closeFaq } = useReviewFaq(props, textOnly, write, () => submit(false))

const titleLimit = 200
const bodyLimit = 16000
// The counters sit under the fields and are not part of their labels, so each field keeps its plain name.
const bodyField = ref<HTMLTextAreaElement>()
// An inline reply opens where the reader clicked, ready to type.
onMounted(() => { if (props.inline) bodyField.value?.focus({ preventScroll: true }) })
const titleId = useId()
const bodyId = useId()
const counter = (value: string, limit: number) => `${format.value.number([...value].length)} / ${format.value.number(limit)}`
watch(() => props.parentId, () => {
  // Switching the reply target in a card keeps the text and returns to the field.
  if (props.inline) bodyField.value?.focus({ preventScroll: true })
})
// Steps open in a new tab so the text being written stays here; returning rechecks.
const steps: Record<string, string> = {
  campus_eligibility: '/me/verification',
  identity_verified: '/me/account/identity',
  phone_bound: '/me/account',
  content_access: '/me/verification',
}
const stepLabels: Record<string, string> = {
  campus_eligibility: 'academic.requirementStep.campus_eligibility',
  identity_verified: 'academic.requirementStep.identity_verified',
  phone_bound: 'phone.bind',
  content_access: 'academic.requirementStep.campus_eligibility',
}
const missingCondition: Record<string, string> = {
  phone_binding_required: 'phone_bound',
  campus_verification_required: 'campus_eligibility',
  identity_verification_required: 'identity_verified',
  content_admission_required: 'content_access',
}
const writeStep = computed(() => missingCondition[write.error.value])
</script>

<template>
  <!-- An inline editor sits inside a review card (a reply under it): no card of its own,
       no heading, the text field first and the actions on one line. -->
  <form
    ref="form"
    class="editor stack"
    :class="inline ? 'inline' : 'card'"
    novalidate
    @submit.prevent="submit(false)"
  >
    <header
      v-if="!inline"
      class="editor-head"
    >
      <h2>{{ t(`academic.editor.heading.${kind}`) }}</h2>
      <a
        v-if="kind === 'course'"
        class="faq-link"
        href="/legal/review-faq"
        target="_blank"
        rel="noopener"
      ><CircleHelp aria-hidden="true" />{{ t('academic.faq.link') }}</a>
    </header>

    <section
      v-if="showEligibility"
      class="eligibility"
      :aria-label="t('academic.editor.eligibility')"
    >
      <AsyncState
        :status="composer ? 'ready' : context.status.value"
        :error="context.error.value"
        @retry="context.reload"
      >
        <template v-if="composer">
          <ul class="row eligibility-list">
            <li
              v-for="requirement in composer.requirements"
              :key="requirement.key"
            >
              <StatusTag :tone="requirement.state === 'satisfied' ? 'success' : requirement.state === 'missing' ? 'warning' : 'neutral'">
                {{ t(`academic.requirement.${requirement.key}`) }} · {{ t(`academic.requirementState.${requirement.state}`) }}
              </StatusTag>
              <a
                v-if="requirement.state === 'missing' && steps[requirement.key]"
                class="eligibility-step"
                :href="steps[requirement.key]"
                target="_blank"
              >{{ t(stepLabels[requirement.key]!) }}</a>
            </li>
          </ul>
          <p
            class="small"
            :class="composer.allowed ? 'muted' : ''"
          >
            {{ t(`academic.composer.${composer.state}`) }}
          </p>
          <div class="row">
            <button
              v-if="session.state.value !== 'member'"
              class="btn btn-sm btn-primary"
              type="button"
              @click="session.signIn"
            >
              {{ t('account.signIn') }}
            </button>
            <button
              class="btn btn-sm btn-ghost"
              type="button"
              :disabled="context.status.value === 'loading'"
              @click="context.reload"
            >
              {{ t('academic.editor.refreshEligibility') }}
            </button>
          </div>
        </template>
      </AsyncState>
    </section>

    <p
      v-if="expires && withdrawn"
      class="notice notice-warning small"
    >
      {{ remaining(expires) }}
    </p>

    <p
      v-if="kind === 'course' && !textOnly && schoolData.data.value"
      class="enrollment-note"
      :class="schoolData.data.value.state === 'inactive' ? 'is-inactive' : 'is-active'"
    >
      <EnrollmentBadge
        v-if="schoolData.data.value.state === 'inactive'"
        status="unknown"
      />
      <ShieldCheck
        v-else
        class="enrollment-icon"
        aria-hidden="true"
      />
      <span>{{ enrollmentNote }}</span>
      <a
        v-if="schoolData.data.value.state !== 'active'"
        href="/me/verification/school-data"
        target="_blank"
      >{{ t(schoolData.data.value.state === 'historical' ? 'academic.editor.enrollmentReopen' : 'academic.editor.enrollmentSetup') }}</a>
    </p>

    <!-- One row per field: the name in a fixed column on the start side and the control
         beside it, in a fixed order. Rows keep their place while data loads, so nothing jumps.
         Narrow forms stack the name above the control. -->
    <fieldset
      class="editor-body"
      :disabled="locked"
    >
      <template v-if="kind === 'course' && !textOnly">
        <div class="form-row">
          <span
            class="row-label"
            aria-hidden="true"
          >{{ t('academic.editor.term') }}</span>
          <div class="row-control">
            <ChoiceGroup
              v-if="termChoices.length"
              v-model="term"
              hide-legend
              :label="t('academic.editor.term')"
              :options="termChoices"
              :disabled="withdrawn"
              :limit="6"
              :more-label="t('academic.editor.moreTerms')"
              :mark-label="t('academic.editor.enrolledMark')"
            />
            <p
              v-else
              class="choice-placeholder"
              aria-live="polite"
            >
              <span class="visually-hidden">{{ t('academic.editor.term') }}</span>
              {{ t(context.status.value === 'ready' ? 'academic.editor.noTerms' : context.status.value === 'error' ? 'academic.editor.termsUnavailable' : 'academic.editor.termsLoading') }}
            </p>
          </div>
        </div>

        <div class="form-row">
          <span
            class="row-label"
            aria-hidden="true"
          >{{ t('academic.editor.teacher') }}</span>
          <div class="row-control">
            <ChoiceGroup
              v-if="term && teachersReady && teacherChoices.length"
              v-model="teachers"
              multiple
              hide-legend
              :label="t('academic.editor.teacher')"
              :options="teacherChoices"
              :disabled="withdrawn"
              :limit="12"
              :more-label="t('academic.editor.moreTeachers')"
              :mark-label="t('academic.editor.enrolledMark')"
            />
            <p
              v-else
              class="choice-placeholder"
              aria-live="polite"
            >
              <span class="visually-hidden">{{ t('academic.editor.teacher') }}</span>
              {{ t(teacherPlaceholder) }}
            </p>
            <p class="field-hint">
              {{ t('academic.editor.teacherHint') }}<template v-if="marksShown">
                {{ t('academic.editor.enrolledLegend') }}
              </template>
            </p>
          </div>
        </div>

        <div class="form-row">
          <span
            class="row-label"
            aria-hidden="true"
          >{{ t('academic.editor.sections.ratings') }}</span>
          <div class="row-control">
            <RatingInput
              v-model="ratings"
              :school-id="schoolId"
              :disabled="locked"
            />
          </div>
        </div>
      </template>

      <div
        v-if="kind !== 'reply'"
        class="form-row"
      >
        <label
          class="row-label"
          :for="titleId"
        >{{ t('academic.editor.title') }}</label>
        <div class="row-control">
          <input
            :id="titleId"
            v-model="title"
            class="input"
            :maxlength="titleLimit"
            :placeholder="kind === 'course' ? t('academic.editor.titlePlaceholder') : undefined"
            required
          >
          <span
            class="counter"
            aria-hidden="true"
          >{{ counter(title, titleLimit) }}</span>
        </div>
      </div>

      <div class="form-row">
        <label
          class="row-label"
          :for="bodyId"
        >{{ t('academic.editor.body') }}</label>
        <div class="row-control">
          <textarea
            :id="bodyId"
            ref="bodyField"
            v-model="body"
            class="textarea"
            :placeholder="placeholder"
            :rows="kind === 'reply' ? (inline ? 3 : 4) : 10"
            :maxlength="bodyLimit"
            required
          />
          <div class="field-foot">
            <p
              v-if="kind === 'mentor'"
              class="field-hint"
            >
              {{ t('academic.editor.templateHint') }}
            </p>
            <p
              v-else-if="kind === 'course'"
              class="field-hint"
            >
              {{ t('academic.editor.courseTemplateHint') }} {{ t('academic.editor.courseWritingTip') }}
            </p>
            <span
              class="counter"
              aria-hidden="true"
            >{{ counter(body, bodyLimit) }}</span>
          </div>
        </div>
      </div>

      <div
        v-if="kind === 'course' && !textOnly"
        class="form-row"
      >
        <span
          class="row-label"
          aria-hidden="true"
        >{{ t('academic.grade.label') }}</span>
        <div class="row-control">
          <GradeInput
            v-model="grade"
            v-model:incomplete="gradeIncomplete"
            hide-label
            :disabled="locked"
          />
        </div>
      </div>

      <label
        v-if="kind === 'course' && !textOnly"
        class="form-row"
      >
        <span class="row-label">{{ t('academic.assessment.title') }}</span>
        <AppSelect
          :model-value="assessmentMethod"
          :disabled="locked"
          :aria-label="t('academic.assessment.title')"
          @update:model-value="assessmentMethod = assessmentMethods.find((method) => method === $event) ?? ''"
        >
          <option value="">
            {{ t('common.notSpecified') }}
          </option>
          <option
            v-for="method in assessmentMethods"
            :key="method"
            :value="method"
          >
            {{ t(`academic.assessment.methods.${method}`) }}
          </option>
        </AppSelect>
      </label>

      <!-- Inline, the signed switch moves to the action line; this row stays only for
           disclosures a reply must choose. -->
      <div
        v-if="!inline || disclosureOptions.length"
        class="form-row"
      >
        <span
          class="row-label"
          aria-hidden="true"
        >{{ t('academic.editor.sections.identity') }}</span>
        <div class="row-control">
          <label
            v-if="identity === 'choice' && !inline"
            class="check switch"
          >
            <input
              v-model="signed"
              type="checkbox"
            >
            <span>{{ t('academic.editor.signed') }}</span>
          </label>
          <p
            v-if="identity === 'choice' && !inline"
            class="field-hint"
          >
            {{ t('academic.editor.signedHint') }}
          </p>
          <p
            v-else-if="identity !== 'choice'"
            class="small muted identity-fixed"
          >
            {{ t(identity === 'signed' ? 'academic.editor.identitySigned' : 'academic.editor.identityAnonymous') }}
          </p>

          <fieldset
            v-if="disclosureOptions.length"
            class="stack-sm"
          >
            <legend class="field-label">
              {{ t('academic.disclosure.title') }}
            </legend>
            <p class="field-hint">
              {{ t(composer?.teacher_reply ? 'academic.disclosure.teacherRequired' : 'academic.disclosure.hint') }}
            </p>
            <label
              v-for="option in disclosureOptions"
              :key="option.key"
              class="check"
            >
              <input
                v-model="disclosures"
                type="checkbox"
                :value="option.key"
                :disabled="option.required && !composer?.teacher_reply"
              >
              <span>{{ t(`academic.disclosure.labels.${option.key}`) }}<template v-if="option.key !== 'teacher'"> · {{ option.value }}</template></span>
            </label>
          </fieldset>
        </div>
      </div>
    </fieldset>

    <!-- The first-review FAQ requirement is explained by its own dialog, so the form does not
         repeat it as a red error; every other failure still shows here. -->
    <MutationNotice
      :busy="write.busy.value"
      :error="write.error.value === 'review_faq_confirmation_required' ? '' : write.error.value"
      :uncertain="write.uncertain.value"
      :success="success"
      @retry="retry"
    />

    <a
      v-if="writeStep"
      :href="steps[writeStep]"
      target="_blank"
    >{{ t(stepLabels[writeStep]!) }}</a>

    <DraftConflict
      v-if="write.error.value === 'conflict' && draftId"
      :latest="latest"
      :latest-error="latestError"
      @load="loadLatest"
      @restore="useLatest"
      @keep="keepMine"
    />

    <p
      v-if="missing.length && !locked"
      class="field-hint missing"
      aria-live="polite"
    >
      {{ t('academic.editor.missing', { items: format.list(missing) }) }}
    </p>
    <div class="form-actions">
      <label
        v-if="inline && identity === 'choice'"
        class="check switch inline-identity"
        :title="t('academic.editor.signedHint')"
      >
        <input
          v-model="signed"
          type="checkbox"
        >
        <span>{{ t('academic.editor.signed') }}</span>
      </label>
      <p
        v-else-if="inline && !disclosureOptions.length"
        class="small muted identity-fixed"
      >
        {{ t(identity === 'signed' ? 'academic.editor.identitySigned' : 'academic.editor.identityAnonymous') }}
      </p>
      <button
        class="btn btn-primary"
        type="submit"
        :disabled="!canPublish"
        :aria-busy="write.busy.value || undefined"
      >
        {{ t(withdrawn ? 'academic.editor.republish' : 'academic.editor.publish') }}
      </button>
      <button
        v-if="kind !== 'reply' || withdrawn"
        class="btn"
        type="button"
        :disabled="locked"
        @click="submit(true)"
      >
        {{ t('academic.editor.saveDraft') }}
      </button>
      <button
        class="btn btn-ghost"
        type="button"
        :disabled="write.busy.value"
        @click="cancel"
      >
        {{ t('common.cancel') }}
      </button>
    </div>
    <!-- Mounted only when needed: most authors confirmed long ago. -->
    <FaqReadingDialog
      v-if="faqOpen"
      :open="faqOpen"
      :publish="faqForPublish"
      @confirmed="faqConfirmed"
      @close="closeFaq"
    />
  </form>
</template>

<style scoped>
.editor-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .25rem 1rem; }
.faq-link { display: inline-flex; align-items: center; gap: .25rem; font-size: .8125rem; }
.faq-link svg { width: 1em; height: 1em; }
.enrollment-note { display: flex; flex-wrap: wrap; align-items: center; gap: .375rem .5rem; margin: 0; padding: .625rem .75rem; border-radius: var(--radius); background: var(--fill); color: var(--label-2); font-size: .875rem; }
.enrollment-note.is-active { background: var(--success-soft); color: var(--label); }
.enrollment-icon { flex: none; width: 18px; height: 18px; color: var(--success); }
.enrollment-note a { font-weight: 550; }
.editor { container-type: inline-size; animation: reveal .45s var(--ease-out); }
.editor.card { box-shadow: var(--shadow-lift); }
.editor.inline { gap: .5rem; }
.editor.inline .form-row { grid-template-columns: minmax(0, 1fr); gap: .375rem; padding-block: .375rem; border: 0; }
.editor.inline .row-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.editor.inline .textarea { min-height: 4.5rem; background: var(--surface); }
.editor.inline .form-actions { align-items: center; justify-content: flex-end; }
.inline-identity { margin-inline-end: auto; font-size: .875rem; }
/* In a card the long hints stay out; the full editor keeps them. */
.editor.inline .missing, .editor.inline .row-control > .field-hint { display: none; }
.editor-body { display: grid; gap: 0; min-width: 0; margin: 0; padding: 0; border: 0; }
.form-row { display: grid; grid-template-columns: 6.5rem minmax(0, 1fr); align-items: start; gap: .5rem 1.25rem; padding-block: .875rem; }
.form-row + .form-row { border-block-start: .5px solid var(--separator); }
.form-row:first-child { padding-block-start: .25rem; }
.row-label { padding-block-start: .5rem; color: var(--label-2); font-size: .875rem; font-weight: 550; text-align: end; }
.row-control { display: grid; gap: .5rem; min-width: 0; }
.row-control > .counter { justify-self: end; margin-block-start: -.25rem; }
.field-foot { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
.field-foot .counter { flex: none; padding-block-start: .125rem; }
.identity-fixed { padding-block-start: .5rem; }
/* The switch sits right after its text in a row, not at the far end of a wide form. */
.row-control > .check.switch { justify-self: start; min-height: 36px; }
/* Holds the height of one row of choices, so the list appearing does not move the form. */
.choice-placeholder { display: flex; align-items: center; min-height: 36px; margin: 0; color: var(--label-3); font-size: .875rem; }
@container (max-width: 36rem) {
  .form-row { grid-template-columns: minmax(0, 1fr); gap: .5rem; }
  .row-label { padding-block-start: 0; text-align: start; }
}
/* The full form keeps one reading column (label column + 46rem) instead of spanning a wide card,
   and its fields sit on the card's surface with a hairline edge rather than a heavy grey block. */
.editor:not(.inline) .editor-body { max-inline-size: calc(6.5rem + 1.25rem + var(--reading)); }
.editor:not(.inline) :is(.input, .textarea) { background: var(--surface); box-shadow: inset 0 0 0 1px var(--separator); }
.editor:not(.inline) :is(.input, .textarea):hover:not(:disabled) { background: var(--surface); box-shadow: inset 0 0 0 1px var(--fill-strong), inset 0 0 0 1px var(--separator); }
.editor:not(.inline) :is(.input, .textarea):focus { box-shadow: 0 0 0 1.5px var(--accent-fill), 0 0 0 5px var(--accent-soft); }
.editor:not(.inline) .input[aria-invalid="true"] { box-shadow: 0 0 0 1.5px var(--danger); }
/* Narrow: the count stays in the flow on its own short line at the end, and the hint takes the full width below. */
@container (max-width: 36rem) {
  .field-foot { flex-direction: column-reverse; gap: .25rem; }
  .field-foot .counter { align-self: flex-end; padding-block-start: 0; }
}
.field-head { display: flex; align-items: baseline; justify-content: space-between; gap: .75rem; }
.counter { color: var(--label-3); font-size: .75rem; font-variant-numeric: tabular-nums; font-weight: 400; }
.missing { margin-block-end: -.375rem; }
.eligibility { display: grid; gap: .5rem; padding: .875rem 1rem; border-radius: var(--radius); background: var(--fill); }
</style>
