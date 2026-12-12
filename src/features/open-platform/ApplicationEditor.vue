<script setup lang="ts">
import { computed, reactive, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation } from '../../shared/composables/async'
import { useLeaveGuard } from '../../shared/composables/leave'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { toast } from '../../shared/ui/toast'
import { redirectProblem, scopes, usePlatformApi, type Application, type ApplicationInput } from './api'

const emit = defineEmits<{ saved: [app: Application] }>()
const { t } = useI18n()
const api = usePlatformApi()

// Create or resubmit. Resubmitting sends the current revision; the new content is reviewed again.
const editing = shallowRef<Application | 'new'>()
const form = reactive({ name: '', purpose: '', redirects: '', clientType: 'confidential' as Application['client_type'], scopes: [] as Application['requested_scopes'] })
const baseline = ref('')
const write = useMutation()
const redirectList = computed(() => form.redirects.split('\n').map((line) => line.trim()).filter(Boolean))
const redirectError = computed(() => {
  if (redirectList.value.length > 10) return t('platform.developer.tooManyRedirects')
  const problem = redirectList.value.map(redirectProblem).find(Boolean)
  if (problem) return t(`platform.developer.redirectProblem.${problem}`)
  if (new Set(redirectList.value).size !== redirectList.value.length) return t('platform.developer.redirectProblem.duplicate')
  return ''
})
const formValid = computed(() => !!form.name.trim() && [...form.name.trim()].length <= 80 && !!form.purpose.trim() && redirectList.value.length > 0 && !redirectError.value && form.scopes.length > 0)
const dirty = computed(() => !!editing.value && JSON.stringify(form) !== baseline.value)
useLeaveGuard(() => (write.uncertain.value ? t('common.leaveUncertain') : dirty.value || write.busy.value ? t('common.leaveUnsaved') : ''))
function edit(app?: Application) {
  Object.assign(form, app
    ? { name: app.name, purpose: app.purpose, redirects: app.redirect_uris.join('\n'), clientType: app.client_type, scopes: [...app.requested_scopes] }
    : { name: '', purpose: '', redirects: '', clientType: 'confidential', scopes: [] })
  baseline.value = JSON.stringify(form)
  editing.value = app ?? 'new'
}
function input(): ApplicationInput {
  const current = editing.value
  return { name: form.name.trim(), purpose: form.purpose.trim(), redirect_uris: redirectList.value, requested_scopes: scopes.filter((scope) => form.scopes.includes(scope)), client_type: form.clientType, ...(current && current !== 'new' ? { revision: current.revision } : {}) }
}
async function save() {
  const current = editing.value
  if (!current || !formValid.value) return
  const body = input()
  const result = current === 'new'
    ? await write.run('app:create', body, (value, key) => api.create(value, key))
    : await write.run(`app:${current.id}:submit`, body, (value, key) => api.submit(current.id, value, key))
  if (result) saved(result)
}
async function retrySave() {
  const result = await write.retry()
  // The retried request is the original create or submit and returns the Application.
  if (result) saved(result as Application)
}
function saved(app: Application) {
  emit('saved', app)
  editing.value = undefined
  toast(t('platform.developer.submitted', { name: app.name }))
}
function closeEditor() {
  if (write.busy.value || write.uncertain.value) return
  editing.value = undefined
  write.dismiss()
}

defineExpose({ edit })
</script>

<template>
  <SheetDialog
    :open="!!editing"
    :title="t(editing === 'new' ? 'platform.developer.create' : 'platform.developer.resubmit')"
    :description="t('platform.developer.formHint')"
    wide
    @close="closeEditor"
  >
    <form
      class="stack"
      novalidate
      @submit.prevent="save"
    >
      <fieldset
        class="stack"
        :disabled="write.busy.value || write.uncertain.value"
      >
        <div class="field">
          <label
            class="field-label"
            for="app-name"
          >{{ t('platform.developer.name') }}</label>
          <input
            id="app-name"
            v-model="form.name"
            class="input"
            maxlength="80"
            autocomplete="off"
          >
        </div>
        <div class="field">
          <label
            class="field-label"
            for="app-purpose"
          >{{ t('platform.developer.purpose') }}</label>
          <textarea
            id="app-purpose"
            v-model="form.purpose"
            class="textarea"
            maxlength="1000"
            aria-describedby="app-purpose-hint"
          />
          <span
            id="app-purpose-hint"
            class="field-hint"
          >{{ t('platform.developer.purposeHint') }}</span>
        </div>
        <div class="field">
          <label
            class="field-label"
            for="app-redirects"
          >{{ t('platform.developer.redirects') }}</label>
          <textarea
            id="app-redirects"
            v-model="form.redirects"
            class="textarea mono"
            rows="3"
            inputmode="url"
            :aria-invalid="!!redirectError"
            aria-describedby="app-redirects-hint"
          />
          <span
            id="app-redirects-hint"
            :class="redirectError ? 'field-error' : 'field-hint'"
          >{{ redirectError || t('platform.developer.redirectsHint') }}</span>
        </div>
        <fieldset class="stack-sm">
          <legend class="field-label">
            {{ t('platform.developer.clientType') }}
          </legend>
          <label
            v-for="type in (['confidential', 'public'] as const)"
            :key="type"
            class="check"
          >
            <input
              v-model="form.clientType"
              name="application-client-type"
              type="radio"
              :value="type"
            >
            <span class="stack-xs">
              <span>{{ t(`platform.developer.clientTypes.${type}.title`) }}</span>
              <span class="subtle">{{ t(`platform.developer.clientTypes.${type}.detail`) }}</span>
            </span>
          </label>
        </fieldset>
        <fieldset class="stack-sm">
          <legend class="field-label">
            {{ t('platform.developer.scopes') }}
          </legend>
          <label
            v-for="scope in scopes"
            :key="scope"
            class="check"
          >
            <input
              v-model="form.scopes"
              type="checkbox"
              :value="scope"
            >
            <span class="stack-xs">
              <span>{{ t(`platform.scopes.${scope}.title`) }}</span>
              <span class="subtle">{{ t(`platform.scopes.${scope}.detail`) }}</span>
            </span>
          </label>
        </fieldset>
      </fieldset>
      <MutationNotice
        :busy="write.busy.value"
        :error="write.error.value"
        :uncertain="write.uncertain.value"
        @retry="retrySave"
      />
      <div class="form-actions">
        <button
          class="btn btn-primary"
          type="submit"
          :disabled="!formValid || write.busy.value || write.uncertain.value"
        >
          {{ t('platform.developer.submit') }}
        </button>
        <button
          class="btn"
          type="button"
          :disabled="write.busy.value || write.uncertain.value"
          @click="closeEditor"
        >
          {{ t('common.cancel') }}
        </button>
      </div>
    </form>
  </SheetDialog>
</template>

<style scoped>
.mono { font-family: var(--mono); font-size: .875rem; }
.check { display: flex; align-items: flex-start; gap: .5rem; }
.check input { margin-block-start: .25rem; }
.stack-xs { display: grid; gap: .125rem; }
</style>
