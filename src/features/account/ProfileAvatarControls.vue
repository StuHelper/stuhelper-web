<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ApiError, errorCode } from '../../shared/api/errors'
import { MediaUploadApi, readyStates, Upload } from '../../shared/api/media-upload'
import { useMutation } from '../../shared/composables/async'
import { useErrorText } from '../../shared/ui/messages'
import { useHttp, type AvatarChange, type Profile } from '../../shared/session'
import ProfileAvatar from './ProfileAvatar.vue'
import ProfileSubmissionNotice from './ProfileSubmissionNotice.vue'

const props = defineProps<{
  id: string
  nickname: string
  active?: string
  submission?: Profile['avatar_submission_state']
  disabled: boolean
  editable: boolean
  revision: number
  write: (selection: AvatarChange, key: string) => Promise<Profile | undefined>
}>()
const emit = defineEmits<{ saved: [profile: Profile]; busy: [locked: boolean]; reload: [] }>()
const { t } = useI18n()
const message = useErrorText()
const media = new MediaUploadApi(useHttp())
const mutation = useMutation()
const input = ref<HTMLInputElement>()
const transfer = shallowRef<Upload>()
const uploadBusy = ref(false)
const uploadError = ref('')
const locked = computed(() => uploadBusy.value || mutation.busy.value || mutation.uncertain.value)
const disabled = computed(() => props.disabled || locked.value)
const allowed = ['image/jpeg', 'image/png', 'image/webp']

watch(locked, value => emit('busy', value), { flush: 'sync' })

function choose(event: Event) {
  const target = event.currentTarget as HTMLInputElement
  const file = target.files?.[0]
  transfer.value = undefined
  uploadError.value = ''
  mutation.dismiss()
  if (!file) return
  if (!allowed.includes(file.type) || file.size === 0) {
    uploadError.value = t('profile.avatar.type')
    target.value = ''
    return
  }
  transfer.value = new Upload(media, file, 'profile_avatar')
}

function saved(profile: Profile | undefined) {
  if (!profile) return
  transfer.value = undefined
  if (input.value) input.value.value = ''
  emit('saved', profile)
}

async function change(version: string) {
  const selection = { avatar_version_id: version, revision: props.revision }
  saved(await mutation.run('profile-avatar', selection, props.write))
}

async function upload() {
  const selected = transfer.value
  if (disabled.value || !selected) return
  uploadBusy.value = true
  uploadError.value = ''
  try {
    const intake = await media.checkIntake(selected.purpose, selected.file.size)
    if (intake.mode === 'paused') throw new ApiError(intake.reason ?? 'unavailable')
    const version = await selected.run()
    if (!readyStates.includes(version.state) && version.state !== 'verifying') throw new ApiError(version.error_code || 'unavailable')
    await change(version.id)
  } catch (error) {
    uploadError.value = message(errorCode(error))
  } finally { uploadBusy.value = false }
}

async function retry() {
  saved(await mutation.retry() as Profile | undefined)
}
</script>

<template>
  <section
    class="card stack"
    aria-labelledby="profile-avatar-title"
  >
    <div class="row">
      <ProfileAvatar
        :id="id"
        :nickname="nickname"
        :version="active"
      />
      <h2
        id="profile-avatar-title"
        class="d-title"
      >
        {{ t('profile.avatar.title') }}
      </h2>
    </div>
    <ProfileSubmissionNotice :avatar="submission" />
    <template v-if="editable">
      <p
        v-if="uploadBusy"
        role="status"
        class="muted small"
      >
        {{ t('profile.avatar.uploading') }}
      </p>
      <p
        v-if="uploadError || mutation.error.value"
        role="alert"
        class="notice notice-warning small"
      >
        {{ uploadError || message(mutation.error.value) }}
      </p>
      <button
        v-if="mutation.error.value === 'conflict'"
        class="btn btn-sm"
        type="button"
        @click="mutation.dismiss(); emit('reload')"
      >
        {{ t('profile.reload') }}
      </button>
      <div class="field">
        <label
          class="field-label"
          for="profile-avatar-file"
        >{{ t('profile.avatar.choose') }}</label>
        <input
          id="profile-avatar-file"
          ref="input"
          class="input avatar-file"
          type="file"
          :accept="allowed.join(',')"
          :disabled="disabled"
          @change="choose"
        >
      </div>
      <div class="form-actions">
        <button
          v-if="active"
          class="btn"
          type="button"
          :disabled="disabled"
          @click="change('')"
        >
          {{ t('profile.avatar.remove') }}
        </button>
        <button
          v-if="submission === 'pending'"
          class="btn"
          type="button"
          :disabled="disabled"
          @click="change(active ?? '')"
        >
          {{ t('profile.avatar.cancelPending') }}
        </button>
        <button
          v-if="mutation.uncertain.value"
          class="btn btn-primary"
          type="button"
          :disabled="mutation.busy.value"
          @click="retry"
        >
          {{ t('common.retryOriginal') }}
        </button>
        <button
          v-else
          class="btn btn-primary"
          type="button"
          :disabled="disabled || !transfer"
          @click="upload"
        >
          {{ t('profile.avatar.upload') }}
        </button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.avatar { --avatar: 3.5rem; }
.avatar-file { min-inline-size: 0; max-inline-size: 100%; }
</style>
