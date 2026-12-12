<script setup lang="ts">
import { computed, nextTick, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFormat } from '../../app/i18n'
import { isolate } from '../../shared/format'
import CollapseSection from '../../shared/ui/CollapseSection.vue'
import StatusTag from '../../shared/ui/StatusTag.vue'
import ActionError from './ActionError.vue'
import type { Application } from './api'
import type { useVerificationFlow } from './flow'

const props = defineProps<{
  flow: ReturnType<typeof useVerificationFlow>
  linkedApplication?: Application
  label: (prefix: string, code: string) => string
}>()
const { flow, label } = props
const { removal } = flow
const { t } = useI18n()
const format = useFormat()

function chooseRemoval(id = '', kind: 'revoke' | 'delete' = 'revoke') {
  if (removal.id === id && removal.kind === kind) return
  Object.assign(removal, { id, kind, reason: '' })
  if (flow.errorTarget.value === 'removal') flow.error.value = ''
}

// Applications and requests still waiting on someone are shown; finished ones are folded into the history.
const openApplicationStates = ['in_progress', 'pending_review', 'supplement_required']
const openApplications = computed(() => {
  const rows = flow.applications.value.filter(item => openApplicationStates.includes(item.state))
  const target = props.linkedApplication
  return target && !rows.some(item => item.id === target.id) ? [target, ...rows] : rows
})
const pastApplications = computed(() => flow.applications.value.filter(item => !openApplicationStates.includes(item.state) && item.id !== props.linkedApplication?.id))
const applicationCardID = (id: string) => `student-application-${id}`
watch(() => props.linkedApplication?.id, async (id) => {
  if (!id) return
  await nextTick()
  const card = document.getElementById(applicationCardID(id))
  card?.focus({ preventScroll: true })
  card?.scrollIntoView({ block: 'nearest' })
}, { immediate: true })
const openRequests = computed(() => flow.requests.value.filter((item) => item.state === 'pending'))
const pastRequests = computed(() => flow.requests.value.filter((item) => item.state !== 'pending'))
const applicationTone = (state: string) => (state === 'approved' ? 'success' : state === 'rejected' ? 'danger' : openApplicationStates.includes(state) ? 'warning' : 'neutral')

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
  <section
    v-if="flow.credentials.value.length"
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
            :disabled="flow.busy.value"
            @click="chooseRemoval(credential.id, 'revoke')"
          >
            {{ t('verification.requestRevoke') }}
          </button>
          <button
            class="btn btn-sm btn-ghost"
            type="button"
            :disabled="flow.busy.value"
            @click="chooseRemoval(credential.id, 'delete')"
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
              :disabled="flow.busy.value"
              @click="chooseRemoval()"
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
    v-if="openApplications.length"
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
    v-if="openRequests.length"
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
    v-if="pastApplications.length || pastRequests.length || flow.cursors.applications || flow.cursors.requests"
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
</template>

<style scoped>
.profile { display: grid; gap: .75rem; margin-block-start: .25rem; padding: 1rem; border-radius: var(--radius); background: var(--fill); animation: panel-in .2s var(--ease-out); }
.profile .facts { grid-template-columns: repeat(auto-fill, minmax(min(100%, 9rem), 1fr)); }
.applications .card { padding-block: .875rem; }
.history { display: grid; padding: 0; overflow: hidden; }
.history li { display: flex; align-items: center; justify-content: space-between; gap: .75rem; padding: .75rem 1rem; }
.history li + li { border-block-start: 1px solid var(--separator); }
.history-main { display: grid; gap: .125rem; min-width: 0; overflow-wrap: anywhere; }
</style>
