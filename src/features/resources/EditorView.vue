<script setup lang="ts">
import AppSelect from '../../shared/ui/AppSelect.vue'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import AttachmentEditor from './AttachmentEditor.vue'
import { useResourceAttachments } from './resourceAttachments'
import { useResourceDraft } from './resourceDraft'
import { useMutation } from '../../shared/composables/async'
import { useLeaveGuard } from '../../shared/composables/leave'
import AsyncState from '../../shared/ui/AsyncState.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import PageHeader from '../../shared/ui/PageHeader.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import { localName, useResourcesApi, type Resource } from './api'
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
const api = useResourcesApi()
const draft = useResourceDraft(props, api)
const {
  entry, metadata, tags, tagsInvalid, consent, dirty, saving, setup, capabilities,
  category, courseMissing, changeCategory, applyEnrollment, save, retrySave,
} = draft
const submitting = useMutation()
const submitted = ref(false)
const uploads = useResourceAttachments(api, draft, submitting, submitted)
const { proposal, attachmentMode, hasFileChanges, anyBusy, anyUncertain } = uploads
const step = computed(() => !entry.value || dirty.value || (!attachmentMode.value && !proposal.value) ? 1 : proposal.value?.file ? 3 : 2)
// 一次只显示当前步骤。上传完成后文件状态仍和提交审核一起显示。已完成的步骤可以点回去修改。
const viewStep = ref(step.value)
watch(step, (value) => { viewStep.value = value })

const canSubmit = computed(() => !!proposal.value?.file && proposal.value.state === 'draft' && !dirty.value && !hasFileChanges.value && !anyBusy.value && !anyUncertain.value)

useLeaveGuard(() => (anyUncertain.value ? t('common.leaveUncertain') : dirty.value || anyBusy.value || hasFileChanges.value ? t('common.leaveUnsaved') : ''))
onMounted(() => {
  void setup.reload()
})

async function submit() {
  const current = entry.value
  if (!current || !canSubmit.value) return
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
          <AttachmentEditor
            v-show="viewStep >= 2"
            :uploads="uploads"
            :draft="draft"
            :capabilities="capabilities"
          />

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
                :disabled="!canSubmit"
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
.stepper { display: flex; flex-wrap: wrap; gap: .375rem; }
.stepper-item { min-height: 36px; padding: .25rem .875rem; border: 0; border-radius: var(--pill); background: var(--fill); color: var(--label-2); font: inherit; font-size: .875rem; cursor: pointer; }
.stepper-item[aria-current="step"] { background: var(--button-fill); color: var(--on-accent); font-weight: 550; }
.stepper-item[data-done]::before { content: "✓ "; color: var(--c-green); }
.stepper-item:disabled { opacity: .5; cursor: default; }
.origin-choice { justify-content: flex-start; gap: .5rem; padding: .375rem .875rem; border-radius: var(--pill); background: var(--fill); }
.origin-choice > span { order: 0; padding: 0; }
</style>
