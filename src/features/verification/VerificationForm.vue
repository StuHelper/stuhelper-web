<script setup lang="ts">
import { computed } from 'vue'
import CameraCapture from './CameraCapture.vue'
import MaterialThumb from './MaterialThumb.vue'
import AppSelect from '../../shared/ui/AppSelect.vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import type { useVerificationFlow } from './flow'
import ActionError from './ActionError.vue'
import CheckGate from './CheckGate.vue'

const props = defineProps<{
  flow: ReturnType<typeof useVerificationFlow>
  label: (prefix: string, code: string, fallback?: string) => string
  shownError: string
  cooldownSeconds: number
  methodDescription: string
}>()
const { flow } = props
const { form } = flow
const { t } = useI18n()
const format = useFormat()
const chosen = computed(() => [flow.school.value?.name, flow.asksKind.value && flow.chooseStudy.value ? t(`verification.kinds.${flow.kind.value}`) : '', t(`verification.methods.${flow.selectedMethod.value}`)].filter(Boolean).join(' · '))
const canChangeToManual = computed(() => props.shownError === 'school_manual_review_required'
  && flow.availableMethods.value.includes('manual_material_review') && flow.methodAllowed('manual_material_review'))
function changeToManual() {
  flow.backToMethod()
  flow.chooseMethod('manual_material_review')
}
</script>

<template>
  <form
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
        :disabled="flow.busy.value || flow.checkUncertain.value || cooldownSeconds > 0 || (flow.manual.value && !flow.materials.value.length)"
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
</template>

<style scoped>
.chosen { justify-self: start; padding: .25rem .75rem; border-radius: var(--pill); background: var(--accent-soft); color: var(--accent); font-size: .875rem; font-weight: 550; overflow-wrap: anywhere; }
@media (max-width: 640px) {
  .form-actions .btn { flex: 1 1 auto; }
}
</style>
