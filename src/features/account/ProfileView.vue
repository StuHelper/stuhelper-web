<script setup lang="ts">
import { Eye } from 'lucide-vue-next'
import { computed, nextTick, reactive, ref, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useScopedQuery } from '../../shared/composables/async'
import { staleTimes } from '../../shared/query'
import { useLeaveGuard } from '../../shared/composables/leave'
import { useSession, type Profile } from '../../shared/session'
import AsyncState from '../../shared/ui/AsyncState.vue'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { toast } from '../../shared/ui/toast'
import { useErrorText } from '../../shared/ui/messages'
import MeLayout from './MeLayout.vue'
import ProfileAvatarControls from './ProfileAvatarControls.vue'
import ProfileSubmissionNotice from './ProfileSubmissionNotice.vue'
import PublicProfileView from './PublicProfileView.vue'
import { feature, useCapabilities } from '../../shared/capabilities'

const capabilities = useCapabilities()
const manageAvatar = computed(() => capabilities.status.value === 'ready' && capabilities.has(feature.profileAvatarManagement))

// The owner's profile: nickname, bio and which academic facts the public profile shows.
// Lengths count Unicode code points, as the server does.
type Visibility = Profile['visibility']
type CardConsent = Profile['group_card_consent']

const { t } = useI18n()
const errorText = useErrorText()
const session = useSession()

const profile = useScopedQuery(
  (scope) => [scope.principalId ?? 'anon', scope.schoolId ?? 'global', 'profiles', 'me'],
  (signal) => session.currentProfile(signal),
  { staleTime: staleTimes.detail },
)
const form = reactive({ nickname: '', bio: '', visibility: { school: true, badge: true, department: true, grade: false, reviews: true, resources: true } as Visibility, card: { school: false, grade: false, department: false, name: false, student_id: false, gender: false, nickname: false } as CardConsent })
const baseline = ref('')
const snapshot = () => JSON.stringify(form)
watch(() => profile.data.value, (value) => {
  if (!value) return
  Object.assign(form, { nickname: value.nickname, bio: value.bio, visibility: { ...value.visibility }, card: { ...value.group_card_consent } })
  baseline.value = snapshot()
}, { immediate: true })
const dirty = computed(() => !!baseline.value && snapshot() !== baseline.value)
const points = (value: string) => [...value].length
const nickname = computed(() => form.nickname.trim())
const nicknameError = computed(() => (!nickname.value && profile.data.value?.nickname ? t('profile.nicknameRequired') : points(nickname.value) > 20 ? t('profile.tooLong', { max: 20 }) : ''))
const bioError = computed(() => (points(form.bio) > 120 ? t('profile.tooLong', { max: 120 }) : ''))
const write = useMutation()
const saving = computed(() => write.busy.value || write.uncertain.value)
const avatarBusy = ref(false)
const saveError = ref('')
useLeaveGuard(() => (write.uncertain.value || avatarBusy.value ? t('common.leaveUncertain') : dirty.value || saving.value ? t('common.leaveUnsaved') : ''))

const switches: (keyof Visibility)[] = ['school', 'badge', 'department', 'grade', 'reviews', 'resources']
// Fields a QQ group may put on the member's group card. Each is off until the owner allows it.
const cardFields: (keyof CardConsent)[] = ['nickname', 'name', 'school', 'department', 'grade', 'student_id', 'gender']

async function save() {
  const current = profile.data.value
  if (!current || nicknameError.value || bioError.value || saving.value || avatarBusy.value) return
  saveError.value = ''
  const body = { nickname: nickname.value, bio: form.bio.trim(), visibility: { ...form.visibility }, group_card_consent: { ...(capabilities.has(feature.groups) ? form.card : current.group_card_consent) }, revision: current.revision }
  const saved = await write.run('profile', body, (input, key) => session.saveProfile(input, key))
  if (saved) await applySave(saved)
  else saveError.value = write.error.value === 'conflict' ? t('profile.conflict') : errorText(write.error.value)
}
async function retry() {
  const saved = await write.retry() as Profile | undefined
  if (saved) {
    saveError.value = ''
    await applySave(saved)
  } else saveError.value = write.error.value === 'conflict' ? t('profile.conflict') : errorText(write.error.value)
}
async function applySave(saved: Profile) {
  const submittedNickname = nickname.value
  const changedNickname = submittedNickname !== profile.data.value?.nickname
  profile.data.value = saved
  if (!changedNickname || !saved.nickname_submission_state) toast(t('profile.saved'))
  if (changedNickname && saved.nickname_submission_state === 'rejected') {
    await nextTick()
    form.nickname = submittedNickname
  }
}
async function reloadKeepingInput() {
  const typed = JSON.parse(snapshot()) as typeof form
  const previous = JSON.parse(baseline.value) as typeof form
  await profile.reload()
  if (!profile.data.value) return
  await restoreInput(typed, previous)
  saveError.value = ''
}
async function restoreInput(typed: typeof form, previous: typeof form) {
  await nextTick()
  if (typed.nickname !== previous.nickname) form.nickname = typed.nickname
  if (typed.bio !== previous.bio) form.bio = typed.bio
  for (const key of switches) if (typed.visibility[key] !== previous.visibility[key]) form.visibility[key] = typed.visibility[key]
  for (const key of cardFields) if (typed.card[key] !== previous.card[key]) form.card[key] = typed.card[key]
}
async function saveAvatar(saved: Profile) {
  const typed = JSON.parse(snapshot()) as typeof form
  const previous = JSON.parse(baseline.value) as typeof form
  profile.data.value = saved
  await restoreInput(typed, previous)
  if (!saved.avatar_submission_state) toast(t('profile.saved'))
}

watchEffect((cleanup) => {
  const current = profile.data.value
  if (current?.avatar_submission_state !== 'pending' && current?.nickname_submission_state !== 'pending') return
  const stop = new AbortController()
  let refreshing = false
  const timer = setInterval(async () => {
    if (refreshing || document.visibilityState !== 'visible' || dirty.value || saving.value || avatarBusy.value) return
    refreshing = true
    try {
      const latest = await session.currentProfile(stop.signal)
      if (!stop.signal.aborted && !dirty.value && !saving.value && !avatarBusy.value && latest.revision >= (profile.data.value?.revision ?? 0)) profile.data.value = latest
    } catch { /* The next status check may succeed. */ } finally { refreshing = false }
  }, 10_000)
  cleanup(() => { clearInterval(timer); stop.abort() })
})

// The preview shows the saved public profile exactly as other people receive it.
const previewOpen = ref(false)
</script>

<template>
  <MeLayout
    :title="t('profile.title')"
    :description="t('profile.description')"
  >
    <AsyncState
      :status="profile.status.value"
      :error="profile.error.value"
      @retry="profile.reload()"
    >
      <ProfileAvatarControls
        v-if="profile.data.value"
        :id="profile.data.value.id"
        :nickname="profile.data.value.nickname"
        :active="profile.data.value.avatar_version_id"
        :submission="profile.data.value.avatar_submission_state"
        :revision="profile.data.value.revision"
        :editable="manageAvatar"
        :disabled="saving"
        :write="session.changeProfileAvatar"
        @saved="saveAvatar"
        @busy="avatarBusy = $event"
        @reload="reloadKeepingInput"
      />
      <form
        class="stack-lg"
        novalidate
        @submit.prevent="save"
      >
        <fieldset
          class="profile-fields stack-lg"
          :disabled="saving || avatarBusy"
        >
          <section
            class="card stack"
          >
            <div class="row-between">
              <p class="subtle">
                {{ dirty ? t('profile.previewSavedOnly') : t('profile.previewHint') }}
              </p>
              <button
                class="btn btn-sm"
                type="button"
                :disabled="!profile.data.value?.nickname"
                @click="previewOpen = true"
              >
                <Eye aria-hidden="true" />{{ t('profile.preview') }}
              </button>
            </div>
            <div class="field">
              <label
                class="field-label"
                for="profile-nickname"
              >{{ t('profile.nickname') }}</label>
              <input
                id="profile-nickname"
                v-model="form.nickname"
                class="input"
                autocomplete="nickname"
                :aria-invalid="!!nicknameError"
                aria-describedby="profile-nickname-hint"
              >
              <span
                id="profile-nickname-hint"
                :class="nicknameError ? 'field-error' : 'field-hint'"
              >{{ nicknameError || `${points(nickname)}/20` }}</span>
            </div>
            <ProfileSubmissionNotice :nickname="profile.data.value?.nickname_submission_state" />
            <div class="field">
              <label
                class="field-label"
                for="profile-bio"
              >{{ t('profile.bio') }}</label>
              <textarea
                id="profile-bio"
                v-model="form.bio"
                class="textarea"
                :aria-invalid="!!bioError"
                aria-describedby="profile-bio-hint"
              />
              <span
                id="profile-bio-hint"
                :class="bioError ? 'field-error' : 'field-hint'"
              >{{ bioError || `${points(form.bio)}/120` }}</span>
            </div>
          </section>
          <section
            class="section"
            aria-labelledby="profile-public"
          >
            <h2
              id="profile-public"
              class="d-title"
            >
              {{ t('profile.publicShows') }}
            </h2>
            <p class="muted small">
              {{ t('profile.publicHint') }}
            </p>
            <div class="card stack">
              <label
                v-for="key in switches"
                :key="key"
                class="check switch"
              >
                <input
                  v-model="form.visibility[key]"
                  type="checkbox"
                >
                <span>{{ t(`profile.visibility.${key}`) }}</span>
              </label>
            </div>
          </section>
          <section
            v-if="capabilities.has(feature.groups)"
            class="section"
            aria-labelledby="profile-card"
          >
            <h2
              id="profile-card"
              class="d-title"
            >
              {{ t('profile.card.title') }}
            </h2>
            <p class="muted small">
              {{ t('profile.card.hint') }}
            </p>
            <div class="card stack">
              <label
                v-for="key in cardFields"
                :key="key"
                class="check switch"
              >
                <input
                  v-model="form.card[key]"
                  type="checkbox"
                >
                <span>{{ t(`profile.card.fields.${key}`) }}</span>
              </label>
            </div>
          </section>
        </fieldset>
        <div
          v-if="saveError"
          class="notice notice-warning row-between"
          role="alert"
        >
          <span>{{ saveError }}</span>
          <button
            class="btn btn-sm"
            type="button"
            @click="write.uncertain.value ? retry() : reloadKeepingInput()"
          >
            {{ t(write.uncertain.value ? 'common.retryOriginal' : 'profile.reload') }}
          </button>
        </div>
        <div class="form-actions save">
          <button
            class="btn btn-primary"
            type="submit"
            :disabled="!dirty || !!nicknameError || !!bioError || saving || avatarBusy"
          >
            {{ t('profile.save') }}
          </button>
          <span
            v-if="dirty"
            class="subtle"
          >{{ t('profile.unsaved') }}</span>
        </div>
      </form>
    </AsyncState>

    <SheetDialog
      :open="previewOpen"
      :title="t('profile.previewTitle')"
      :description="t('profile.previewDescription')"
      @close="previewOpen = false"
    >
      <PublicProfileView
        v-if="previewOpen && profile.data.value"
        :id="profile.data.value.id"
        preview
      />
    </SheetDialog>
  </MeLayout>
</template>

<style scoped>
.profile-fields { min-inline-size: 0; border: 0; margin: 0; padding: 0; }
.check { display: flex; align-items: center; gap: .5rem; }
.save { position: sticky; inset-block-end: calc(var(--tab-height) + 1rem); }
@media (min-width: 761px) { .save { position: static; } }
</style>
