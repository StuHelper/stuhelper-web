<script setup lang="ts">
import AppSelect from '../../shared/ui/AppSelect.vue'
import { computed, ref, toRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation } from '../../shared/composables/async'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import ViolationSelect from '../moderation/ViolationSelect.vue'
import type { ViolationCategory } from '../moderation/categories'
import { useModerationReason } from '../moderation/reason'
import { useResourcesApi, type Receipt, type RequestInput } from './api'
import { markAccepted, requestDraft } from './requestDrafts'

// Withdrawal requests (owner), infringement complaints (anyone) and appeals of
// a previous decision. Submitting a request never changes the resource itself.
// `draftKey` keeps the form's input and its pending write across unmounts (see requestDrafts.ts),
// for forms inside a panel the reader can close.
// `allowNew` follows the server's current eligibility (for appeals, the receipt's latest
// `can_appeal`). When it is false the form sends no new request; a write of unknown outcome may
// still be retried, because that retry repeats the original request with its original key.
const props = withDefaults(defineProps<{ resourceId?: string; owned?: boolean; previousTaskId?: string; draftKey?: string; allowNew?: boolean }>(), { resourceId: undefined, owned: false, previousTaskId: undefined, draftKey: undefined, allowNew: true })
const emit = defineEmits<{ saved: [receipt: Receipt] }>()
const { t } = useI18n()
const api = useResourcesApi()
const initialKind: RequestInput['kind'] = props.previousTaskId ? 'appeal' : props.owned ? 'withdrawal' : 'complaint'
const kept = props.draftKey ? requestDraft(props.draftKey, initialKind) : undefined
const write = kept?.write ?? useMutation()
const kind = kept ? toRef(kept.fields, 'kind') : ref<RequestInput['kind']>(initialKind)
const enteredId = kept ? toRef(kept.fields, 'enteredId') : ref('')
const resource = computed(() => props.resourceId ?? enteredId.value.trim())
const { reason, reasonText, reasonTooLong, reasonCounter, reasonCounterId } = useModerationReason()
const category = kept ? toRef(kept.fields, 'category') : ref<ViolationCategory | ''>('')
const contact = kept ? toRef(kept.fields, 'contact') : ref('')
const evidence = kept ? toRef(kept.fields, 'evidence') : ref('')
if (kept) {
  reason.value = kept.fields.reason
  watch(reason, (value) => { kept.fields.reason = value })
}
const lines = computed(() => evidence.value.split('\n').map(line => line.trim()).filter(Boolean))
const evidenceInvalid = computed(() => lines.value.length > 4 || lines.value.some(line => [...line].length > 2000))
const receipt = kept ? toRef(kept.fields, 'receipt') : ref<Receipt>()
const complaint = computed(() => kind.value === 'complaint')
const locked = computed(() => write.busy.value || write.uncertain.value || !!receipt.value)

async function submit() {
  const id = resource.value
  // A received request is final for this form; sending it again would use a new key.
  if (!id || !props.allowNew || receipt.value) return
  if (!reasonText.value || reasonTooLong.value || evidenceInvalid.value || (complaint.value && !category.value)) return
  const body: RequestInput = {
    kind: kind.value,
    reason: reasonText.value,
    ...(complaint.value && category.value ? { category: category.value } : {}),
    ...(contact.value.trim() ? { contact: contact.value.trim() } : {}),
    evidence: lines.value,
    ...(props.previousTaskId ? { previous_task_id: props.previousTaskId } : {}),
  }
  const result = await write.run(`request:${id}:${kind.value}`, body, (value, key) => api.createRequest(id, value, key))
  if (result) accepted(result)
}
async function retry() {
  // The retried request returns the original receipt.
  const result = await write.retry()
  if (result) accepted(result as Receipt)
}
// A kept form keeps only the receipt once received; the typed text is released (also when the
// answer arrives after the form was closed, since this runs on the kept record).
function accepted(result: Receipt) {
  if (kept) {
    markAccepted(kept, result)
    reason.value = ''
  } else {
    receipt.value = result
  }
  emit('saved', result)
}
</script>

<template>
  <form
    class="stack"
    @submit.prevent="submit"
  >
    <h2>{{ t(previousTaskId ? 'resources.request.appealTitle' : 'resources.request.title') }}</h2>
    <fieldset
      v-if="!(kept && receipt)"
      class="stack"
      :disabled="locked"
    >
      <label
        v-if="!resourceId"
        class="field"
      >
        <span class="field-label">{{ t('resources.request.resourceId') }}</span>
        <input
          v-model="enteredId"
          class="input"
          required
          maxlength="128"
        >
      </label>
      <label
        v-if="!previousTaskId"
        class="field"
      >
        <span class="field-label">{{ t('resources.request.kind') }}</span>
        <AppSelect
          v-model="kind"
          class="select"
        >
          <option
            v-if="owned"
            value="withdrawal"
          >{{ t('resources.request.kinds.withdrawal') }}</option>
          <option value="complaint">{{ t('resources.request.kinds.complaint') }}</option>
        </AppSelect>
      </label>
      <p class="small muted">
        {{ t(`resources.request.hints.${kind}`) }}
      </p>
      <ViolationSelect
        v-if="complaint"
        v-model="category"
        :disabled="locked"
      />
      <div class="field">
        <label class="field">
          <span class="field-label">{{ t('resources.request.reason') }}</span>
          <textarea
            v-model="reason"
            class="textarea"
            required
            :aria-invalid="reasonTooLong || undefined"
            :aria-describedby="reasonCounterId"
          />
        </label>
        <bdi
          :id="reasonCounterId"
          :class="reasonTooLong ? 'field-error' : 'field-hint'"
          dir="ltr"
        >{{ reasonCounter }}</bdi>
      </div>
      <label class="field">
        <span class="field-label">{{ t('resources.request.contact') }}</span>
        <input
          v-model="contact"
          class="input"
          :required="complaint"
          maxlength="500"
        >
      </label>
      <div class="field">
        <label class="field">
          <span class="field-label">{{ t('resources.request.evidence') }}</span>
          <textarea
            v-model="evidence"
            :aria-invalid="evidenceInvalid"
            class="textarea"
            :required="complaint"
            maxlength="8000"
          />
        </label>
        <span class="field-hint">{{ t('resources.request.evidenceHint') }}</span>
      </div>
    </fieldset>
    <MutationNotice
      :busy="write.busy.value"
      :error="write.error.value"
      :uncertain="write.uncertain.value"
      :success="receipt ? t('resources.request.received') : ''"
      @retry="retry"
    />
    <p
      v-if="!allowNew && !receipt"
      class="notice notice-info"
    >
      {{ t('resources.request.appealClosed') }}
    </p>
    <div
      v-if="!receipt || $slots.actions"
      class="form-actions"
    >
      <button
        v-if="!receipt"
        class="btn btn-primary"
        type="submit"
        :disabled="!allowNew || locked || !reasonText || reasonTooLong || evidenceInvalid || (complaint && !category)"
      >
        {{ t('common.submit') }}
      </button>
      <slot name="actions" />
    </div>
  </form>
</template>
