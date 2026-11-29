<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { useAsync, useMutation } from '../../shared/composables/async'
import AsyncState from '../../shared/ui/AsyncState.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import MeLayout from '../account/MeLayout.vue'
import { useAcademic, type ReadingAppealReceipt } from './api'

// The reader's own access to community reviews. A restriction shows when it ends and
// takes an appeal; the page reloads by itself when a temporary restriction runs out.
const { t } = useI18n()
const format = useFormat()
const api = useAcademic()
const appealLimit = 2000

const status = useAsync((signal) => api.readingRestriction(signal))
void status.reload()

const caseId = computed(() => status.data.value?.case_id ?? '')
const until = computed(() => status.data.value?.until ?? '')

let timer: ReturnType<typeof setTimeout> | undefined
watch(until, (value) => {
  if (timer) clearTimeout(timer)
  const wait = value ? Date.parse(value) - Date.now() : NaN
  // Browsers cap timers near 24.8 days; a longer wait is checked again on the next visit.
  if (Number.isFinite(wait) && wait > 0 && wait < 2 ** 31 - 1) timer = setTimeout(() => void status.reload(), wait + 1000)
})
onBeforeUnmount(() => { if (timer) clearTimeout(timer) })

const message = ref('')
const receipt = ref<ReadingAppealReceipt>()
const write = useMutation()
const tooLong = computed(() => [...message.value].length > appealLimit)
async function appeal() {
  const text = message.value.trim()
  const id = caseId.value
  if (!text || tooLong.value || !id) return
  const result = await write.run(`appeal:${id}`, text, (body, key) => api.appealReading(id, body, key))
  if (result) {
    receipt.value = result
    message.value = ''
  }
}
async function retry() {
  const result = await write.retry()
  if (result) receipt.value = result as ReadingAppealReceipt
}
</script>

<template>
  <MeLayout
    :title="t('academic.readingAccess.title')"
    :description="t('academic.readingAccess.description')"
  >
    <AsyncState
      skeleton="detail"
      :status="status.status.value"
      :error="status.error.value"
      @retry="status.reload"
    >
      <section
        v-if="status.data.value"
        class="card stack"
      >
        <p
          v-if="status.data.value.state === 'clear'"
          class="notice notice-success"
        >
          {{ t('academic.readingAccess.clear') }}
        </p>
        <template v-else>
          <p
            class="notice notice-warning"
            role="status"
          >
            {{ status.data.value.state === 'temporary' && until
              ? t('academic.readingAccess.temporary', { time: format.dateTime(until) })
              : t('academic.readingAccess.permanent') }}
          </p>
          <p class="subtle small">
            {{ t('academic.readingAccess.reason') }}
          </p>
        </template>
        <p
          v-if="caseId"
          class="subtle small"
        >
          {{ t('academic.readingAccess.case', { id: caseId }) }}
        </p>

        <form
          v-if="caseId && !receipt"
          class="stack-sm"
          novalidate
          @submit.prevent="appeal"
        >
          <label
            class="field-label"
            for="reading-appeal"
          >{{ t('academic.readingAccess.appealLabel') }}</label>
          <textarea
            id="reading-appeal"
            v-model="message"
            class="input"
            rows="5"
            :maxlength="appealLimit"
            :placeholder="t('academic.readingAccess.appealPlaceholder')"
            :aria-invalid="tooLong || undefined"
            aria-describedby="reading-appeal-count"
          />
          <small
            id="reading-appeal-count"
            class="subtle"
          >{{ t('academic.readingAccess.count', { count: format.number([...message].length), max: format.number(appealLimit) }) }}</small>
          <MutationNotice
            :busy="write.busy.value"
            :error="write.error.value"
            :uncertain="write.uncertain.value"
            success=""
            @retry="retry"
          />
          <div class="row">
            <button
              class="btn btn-primary"
              type="submit"
              :disabled="!message.trim() || tooLong || write.busy.value || write.uncertain.value"
            >
              {{ t('academic.readingAccess.appeal') }}
            </button>
          </div>
        </form>
        <p
          v-if="receipt"
          class="notice notice-success"
          role="status"
        >
          {{ t('academic.readingAccess.appealed', { time: format.dateTime(receipt.submitted_at) }) }}
        </p>
      </section>
    </AsyncState>
  </MeLayout>
</template>
