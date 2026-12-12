<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { useMutation, useScopedQuery } from '../../shared/composables/async'
import { staleTimes } from '../../shared/query'
import AsyncState from '../../shared/ui/AsyncState.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import MeLayout from '../account/MeLayout.vue'
import { ShieldAlert, ShieldCheck } from 'lucide-vue-next'
import { useAccessGuard } from './api'

const { t } = useI18n()
const format = useFormat()
const api = useAccessGuard()
const appealLimit = 2000

const status = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'guard', 'reading-restriction'],
  (signal) => api.readingRestriction(signal),
  { staleTime: staleTimes.feed },
)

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
const write = useMutation()
const tooLong = computed(() => [...message.value].length > appealLimit)
async function appeal() {
  const text = message.value.trim()
  const id = caseId.value
  if (!text || tooLong.value || !id || !status.data.value?.appeal_path) return
  await write.run(`appeal:${id}`, text, async (body, key) => {
    const receipt = await api.appealReading(id, body, key)
    const current = status.data.value
    if (current?.case_id === id) {
      status.data.value = { ...current, case_stage: 'appealed', appeal: receipt, appeal_path: undefined }
      message.value = ''
    }
    return receipt
  })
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
      <!-- The normal state is one status block without an extra card. A restriction keeps its
           status (with the end time) apart from the appeal, and the appeal receipt stays in the
           appeal group, so a sent appeal is not mistaken for the restriction being lifted. -->
      <div
        v-if="status.data.value"
        class="reading stack"
      >
        <section
          class="reading-status"
          :class="status.data.value.state === 'clear' ? 'is-clear' : 'is-limited'"
        >
          <span
            class="reading-icon"
            aria-hidden="true"
          ><ShieldCheck v-if="status.data.value.state === 'clear'" /><ShieldAlert v-else /></span>
          <div class="reading-copy">
            <h2 class="reading-title">
              {{ t(status.data.value.state === 'clear' ? 'academic.readingAccess.clearTitle' : 'academic.readingAccess.limitedTitle') }}
            </h2>
            <p
              v-if="status.data.value.state === 'clear'"
              class="reading-text"
            >
              {{ t('academic.readingAccess.clear') }}
            </p>
            <template v-else>
              <p
                class="reading-text"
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
              class="reading-case"
            >
              {{ t('academic.readingAccess.case', { id: caseId }) }}
            </p>
          </div>
        </section>

        <section
          v-if="status.data.value.appeal_path || status.data.value.appeal || status.data.value.case_stage === 'resolved'"
          class="reading-appeal card"
          aria-labelledby="reading-appeal-title"
        >
          <h2
            id="reading-appeal-title"
            class="reading-appeal-title"
          >
            {{ t('academic.readingAccess.appealTitle') }}
          </h2>
          <form
            v-if="status.data.value.appeal_path"
            class="reading-form"
            novalidate
            @submit.prevent="appeal"
          >
            <div class="reading-field-head">
              <label
                class="field-label"
                for="reading-appeal"
              >{{ t('academic.readingAccess.appealLabel') }}</label>
              <small
                id="reading-appeal-count"
                class="subtle reading-count"
              >{{ t('academic.readingAccess.count', { count: format.number([...message].length), max: format.number(appealLimit) }) }}</small>
            </div>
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
            <MutationNotice
              :busy="write.busy.value"
              :error="write.error.value"
              :uncertain="write.uncertain.value"
              success=""
              @retry="write.retry"
            />
            <div class="row">
              <button
                class="btn btn-primary reading-submit"
                type="submit"
                :disabled="!message.trim() || tooLong || write.busy.value || write.uncertain.value"
              >
                {{ t('academic.readingAccess.appeal') }}
              </button>
            </div>
          </form>
          <p
            v-else-if="status.data.value.case_stage === 'resolved'"
            class="notice notice-info"
            role="status"
          >
            {{ t('academic.readingAccess.caseResolved') }}
          </p>
          <p
            v-else-if="status.data.value.appeal"
            class="notice notice-success"
            role="status"
          >
            {{ t('academic.readingAccess.appealed', { time: format.dateTime(status.data.value.appeal.submitted_at) }) }}
          </p>
        </section>
      </div>
    </AsyncState>
  </MeLayout>
</template>

<style scoped>
.reading-status { display: flex; align-items: flex-start; gap: .875rem; padding: 1rem 1.125rem; border-radius: var(--radius-lg); background: var(--surface); box-shadow: var(--shadow-card); }
.reading-icon { flex: none; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; }
.reading-icon svg { width: 22px; height: 22px; }
.is-clear .reading-icon { background: var(--success-soft); color: var(--success); }
.is-limited .reading-icon { background: var(--warning-soft); color: var(--warning); }
.reading-copy { display: grid; gap: .25rem; min-inline-size: 0; }
.reading-title { font-size: 1rem; font-weight: 650; line-height: 1.4; }
.reading-text { font-size: 1rem; line-height: 1.4; }
.reading-case { color: var(--label-3); font-size: .8125rem; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.reading-appeal { display: grid; gap: 12px; }
.reading-appeal-title { font-size: 1rem; font-weight: 650; }
.reading-form { display: grid; gap: 12px; padding-block-start: 4px; }
.reading-field-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .25rem .75rem; }
.reading-count { margin-inline-start: auto; font-variant-numeric: tabular-nums; }
.reading-submit { min-block-size: 44px; }
@media (max-width: 600px) { .reading-form .row > .reading-submit { flex: 1 1 100%; } }
</style>
