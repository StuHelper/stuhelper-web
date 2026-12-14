<script setup lang="ts">
import { ImagePlus, X } from 'lucide-vue-next'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorCode } from '../../shared/api/errors'
import { feature, useCapabilities } from '../../shared/capabilities'
import { useMutation } from '../../shared/composables/async'
import { useSdk } from '../../shared/session'
import AppSelect from '../../shared/ui/AppSelect.vue'
import MutationNotice from '../../shared/ui/MutationNotice.vue'
import SideDrawer from '../../shared/ui/SideDrawer.vue'
import TagInput from '../../shared/ui/TagInput.vue'
import { useErrorText } from '../../shared/ui/messages'
import { toast } from '../../shared/ui/toast'
import { useCampusId } from '../account/access'
import {
  UploadMediaSession,
  allowedCommunityImageTypes,
  communityPostPurpose,
  squareChannels,
  uploadCommunityImage,
  useCommunityApi,
  type BoyaCourse,
  type Channel,
  type ContentReceipt,
  type CreatePost,
  type LinkedTargetKind,
  type Zone,
} from './api'

const props = withDefaults(defineProps<{
  open: boolean
  initialZone?: Zone
  initialChannel?: Channel
  initialBoyaCourseId?: string
  boyaCourses?: BoyaCourse[]
}>(), {
  initialZone: 'square',
  initialChannel: 'course',
  initialBoyaCourseId: '',
  boyaCourses: () => [],
})

const emit = defineEmits<{
  close: []
  created: [receipt: ContentReceipt, zone: Zone, channel: Channel]
}>()

const { t } = useI18n()
const errorText = useErrorText()
const sdk = useSdk()
const capabilities = useCapabilities()
const canUploadMedia = computed(() => capabilities.has(feature.mediaFiles))
const communityApi = useCommunityApi()
const campusId = useCampusId()
const mutation = useMutation()

interface UploadedImage {
  id: string
  preview: string
  name: string
}

const form = reactive({
  zone: 'square' as Zone,
  channel: 'course' as Channel,
  title: '',
  body: '',
  tags: [] as string[],
  anonymous: false,
  campus: '',
  location: '',
  eventTime: '',
  deadlineAt: '',
  rewardText: '',
  contactHint: '',
  boyaCourseId: '',
  linkedKind: '' as '' | LinkedTargetKind,
  linkedId: '',
})

const images = ref<UploadedImage[]>([])
const uploading = ref(false)
const uploadError = ref('')
const validationError = ref('')
const fileInput = ref<HTMLInputElement>()
let sessionSeq = 0
let unmounted = false
let uploadController: AbortController | null = null
const pendingUploadSessions = new Map<string, UploadMediaSession>()

function fileSessionKey(file: File) {
  return `${file.name}\0${file.size}\0${file.lastModified}\0${file.type}`
}

function abortUploads() {
  uploadController?.abort()
  uploadController = null
  uploading.value = false
}

const channelChoices = computed(() => squareChannels)

function revokeAllPreviews() {
  images.value.forEach((item) => URL.revokeObjectURL(item.preview))
}

onBeforeUnmount(() => {
  unmounted = true
  sessionSeq += 1
  abortUploads()
  pendingUploadSessions.clear()
  revokeAllPreviews()
})

function resetForm() {
  sessionSeq += 1
  abortUploads()
  pendingUploadSessions.clear()
  form.zone = 'square'
  const validInitial = (squareChannels as readonly string[]).includes(props.initialChannel)
  form.channel = validInitial ? props.initialChannel : 'course'
  form.title = ''
  form.body = ''
  form.tags = []
  form.anonymous = false
  form.campus = ''
  form.location = ''
  form.eventTime = ''
  form.deadlineAt = ''
  form.rewardText = ''
  form.contactHint = ''
  form.boyaCourseId = props.initialBoyaCourseId
  form.linkedKind = ''
  form.linkedId = ''
  revokeAllPreviews()
  images.value = []
  uploadError.value = ''
  validationError.value = ''
  mutation.dismiss()
}

watch(() => props.open, (isOpen) => {
  if (isOpen) {
    resetForm()
  } else {
    sessionSeq += 1
    abortUploads()
    pendingUploadSessions.clear()
    revokeAllPreviews()
    images.value = []
  }
}, { immediate: true })

watch(campusId, (next, prev) => {
  if (next === prev) return
  sessionSeq += 1
  abortUploads()
  pendingUploadSessions.clear()
  revokeAllPreviews()
  images.value = []
  uploadError.value = ''
})

async function onSelectImages(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length || !canUploadMedia.value) return
  uploadError.value = ''
  const remaining = Math.max(0, 9 - images.value.length)
  const batch = files.slice(0, remaining)
  if (!batch.length) {
    uploadError.value = t('community.composer.imageLimit')
    return
  }
  const seq = sessionSeq
  uploadController?.abort()
  const controller = new AbortController()
  uploadController = controller
  uploading.value = true
  try {
    for (const file of batch) {
      if (unmounted || seq !== sessionSeq || controller.signal.aborted) return
      if (!allowedCommunityImageTypes.includes(file.type as (typeof allowedCommunityImageTypes)[number])) {
        uploadError.value = t('community.composer.imageType')
        continue
      }
      const key = fileSessionKey(file)
      let session = pendingUploadSessions.get(key)
      if (!session) {
        session = new UploadMediaSession()
        pendingUploadSessions.set(key, session)
      }
      const versionId = await uploadCommunityImage(sdk.http, file, communityPostPurpose, {
        ...session.keys,
        signal: controller.signal,
      })
      if (unmounted || seq !== sessionSeq || controller.signal.aborted) return
      pendingUploadSessions.delete(key)
      images.value.push({ id: versionId, preview: URL.createObjectURL(file), name: file.name })
    }
  } catch (error) {
    if (!unmounted && seq === sessionSeq && !controller.signal.aborted) {
      uploadError.value = errorText(errorCode(error))
    }
  } finally {
    if (uploadController === controller) uploadController = null
    if (seq === sessionSeq) {
      uploading.value = false
    }
  }
}

function removeImage(index: number) {
  const [removed] = images.value.splice(index, 1)
  if (removed) URL.revokeObjectURL(removed.preview)
}

function toIso(localValue: string) {
  const trimmed = localValue.trim()
  if (!trimmed) return undefined
  const ms = Date.parse(trimmed)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}

function buildPayload(): CreatePost | undefined {
  const title = form.title.trim()
  const body = form.body.trim()
  if (!title || !body) {
    validationError.value = t('community.composer.requiredFields')
    return undefined
  }
  validationError.value = ''
  const payload: CreatePost = {
    zone: form.zone,
    channel: form.channel,
    title,
    body,
    tags: form.tags.slice(0, 4),
    anonymous: form.anonymous,
    ...(images.value.length ? { images: images.value.map((img) => img.id) } : {}),
  }
  if (form.zone === 'mutual_aid') {
    const boyaId = form.channel === 'boya' ? form.boyaCourseId.trim() : ''
    payload.mutual_aid = {
      status: 'open',
      ...(form.campus.trim() ? { campus: form.campus.trim() } : {}),
      ...(form.location.trim() ? { location: form.location.trim() } : {}),
      ...(toIso(form.eventTime) ? { event_time: toIso(form.eventTime) } : {}),
      ...(toIso(form.deadlineAt) ? { deadline_at: toIso(form.deadlineAt) } : {}),
      ...(form.rewardText.trim() ? { reward_text: form.rewardText.trim() } : {}),
      ...(form.contactHint.trim() ? { contact_hint: form.contactHint.trim() } : {}),
      ...(boyaId ? { boya_course_id: boyaId } : {}),
    }
    if (boyaId) payload.linked_target = { kind: 'boya_course', id: boyaId }
  } else if (form.linkedKind && form.linkedId.trim()) {
    payload.linked_target = { kind: form.linkedKind, id: form.linkedId.trim() }
  }
  return payload
}

async function submit() {
  if (uploading.value || mutation.busy.value || mutation.uncertain.value) return
  const payload = buildPayload()
  if (!payload) return
  const receipt = await mutation.run('community-post-create', payload, (data, key) => communityApi.createPost(campusId.value, data, key))
  if (!receipt) return
  toast(t(receipt.state === 'pending_review' ? 'community.composer.submittedReview' : 'community.composer.published'))
  emit('created', receipt, form.zone, form.channel)
  emit('close')
}

async function retry() {
  const receipt = await mutation.retry() as ContentReceipt | undefined
  if (!receipt) return
  toast(t(receipt.state === 'pending_review' ? 'community.composer.submittedReview' : 'community.composer.published'))
  emit('created', receipt, form.zone, form.channel)
  emit('close')
}
</script>

<template>
  <SideDrawer
    :open="open"
    :title="t('community.composer.title')"
    :note="t('community.composer.note')"
    @close="emit('close')"
  >
    <form
      id="community-composer-form"
      class="stack"
      @submit.prevent="submit"
    >
      <div class="field">
        <span>{{ t('community.composer.channel') }}</span>
        <div class="community-chip-wrap">
          <button
            v-for="ch in channelChoices"
            :key="ch"
            type="button"
            class="d-chip"
            :aria-pressed="form.channel === ch"
            @click="form.channel = ch"
          >
            {{ t(`community.channels.${ch}`) }}
          </button>
        </div>
      </div>

      <label class="field">
        <span>{{ t('community.composer.postTitle') }}</span>
        <input
          v-model="form.title"
          class="input"
          type="text"
          maxlength="120"
          :placeholder="t('community.composer.titlePlaceholder')"
          required
        >
      </label>

      <label class="field">
        <span>{{ t('community.composer.postBody') }}</span>
        <textarea
          v-model="form.body"
          class="input community-textarea"
          rows="5"
          maxlength="4000"
          :placeholder="t('community.composer.bodyPlaceholder')"
          required
        />
      </label>

      <div
        v-if="form.zone === 'mutual_aid'"
        class="card stack-sm community-aid-box"
      >
        <h3 class="community-subhead">
          {{ t('community.composer.aidDetails') }}
        </h3>
        <label
          v-if="form.channel === 'boya'"
          class="field"
        >
          <span>{{ t('community.composer.boyaCourse') }}</span>
          <AppSelect v-model="form.boyaCourseId">
            <option value="">{{ t('community.composer.boyaCourseNone') }}</option>
            <option
              v-for="course in boyaCourses"
              :key="course.id"
              :value="course.id"
            >
              {{ course.course_name }}
            </option>
          </AppSelect>
        </label>
        <div class="community-two-col">
          <label class="field">
            <span>{{ t('community.aid.campus') }}</span>
            <input
              v-model="form.campus"
              class="input"
              type="text"
              maxlength="64"
              :placeholder="t('community.composer.campusPlaceholder')"
            >
          </label>
          <label class="field">
            <span>{{ t('community.aid.location') }}</span>
            <input
              v-model="form.location"
              class="input"
              type="text"
              maxlength="120"
              :placeholder="t('community.composer.locationPlaceholder')"
            >
          </label>
        </div>
        <div class="community-two-col">
          <label class="field">
            <span>{{ t('community.aid.eventTime') }}</span>
            <input
              v-model="form.eventTime"
              class="input"
              type="datetime-local"
            >
          </label>
          <label class="field">
            <span>{{ t('community.aid.deadline') }}</span>
            <input
              v-model="form.deadlineAt"
              class="input"
              type="datetime-local"
            >
          </label>
        </div>
        <label class="field">
          <span>{{ t('community.aid.reward') }}</span>
          <input
            v-model="form.rewardText"
            class="input"
            type="text"
            maxlength="120"
            :placeholder="t('community.composer.rewardPlaceholder')"
          >
        </label>
        <label class="field">
          <span>{{ t('community.aid.contactHint') }}</span>
          <input
            v-model="form.contactHint"
            class="input"
            type="text"
            maxlength="200"
            :placeholder="t('community.composer.contactHintPlaceholder')"
          >
          <span class="subtle small">{{ t('community.composer.contactHintNote') }}</span>
        </label>
      </div>

      <div
        v-else
        class="community-two-col"
      >
        <label class="field">
          <span>{{ t('community.composer.linkKind') }}</span>
          <AppSelect v-model="form.linkedKind">
            <option value="">{{ t('community.composer.linkNone') }}</option>
            <option value="course">{{ t('nav.courses') }}</option>
            <option value="teacher">{{ t('nav.teachers') }}</option>
            <option value="resource">{{ t('nav.resources') }}</option>
          </AppSelect>
        </label>
        <label
          v-if="form.linkedKind"
          class="field"
        >
          <span>{{ t('community.composer.linkId') }}</span>
          <input
            v-model="form.linkedId"
            class="input"
            type="text"
            maxlength="64"
            :placeholder="t('community.composer.linkIdPlaceholder')"
          >
        </label>
      </div>

      <TagInput
        v-model="form.tags"
        :label="t('community.composer.tags')"
        :hint="t('community.composer.tagsHint')"
        :max="4"
        :max-length="24"
      />

      <div
        v-if="canUploadMedia"
        class="field"
      >
        <span>{{ t('community.composer.images') }}</span>
        <div class="community-upload-row">
          <input
            ref="fileInput"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            multiple
            class="visually-hidden"
            @change="onSelectImages"
          >
          <button
            type="button"
            class="btn btn-sm"
            :disabled="!canUploadMedia || uploading || images.length >= 9"
            @click="fileInput?.click()"
          >
            <ImagePlus aria-hidden="true" />
            <span>{{ uploading ? t('common.loading') : t('community.composer.addImages') }}</span>
          </button>
          <span class="subtle small">{{ t('community.composer.imagesHint') }}</span>
        </div>
        <p
          v-if="uploadError"
          class="notice notice-error"
          role="alert"
        >
          {{ uploadError }}
        </p>
        <div
          v-if="images.length"
          class="community-preview-grid"
        >
          <div
            v-for="(img, idx) in images"
            :key="img.id"
            class="community-preview-item"
          >
            <img
              :src="img.preview"
              :alt="img.name"
            >
            <button
              type="button"
              class="btn btn-icon community-preview-rm"
              :aria-label="t('common.remove')"
              @click="removeImage(idx)"
            >
              <X aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <label class="community-check">
        <input
          v-model="form.anonymous"
          type="checkbox"
        >
        <span>{{ t('community.composer.anonymous') }}</span>
      </label>

      <p
        v-if="validationError"
        class="notice notice-error"
        role="alert"
      >
        {{ validationError }}
      </p>
      <MutationNotice
        :busy="mutation.busy.value"
        :error="mutation.error.value"
        :uncertain="mutation.uncertain.value"
        @retry="retry"
      />
    </form>

    <template #footer>
      <button
        type="button"
        class="btn"
        :disabled="mutation.busy.value || uploading"
        @click="emit('close')"
      >
        {{ t('common.cancel') }}
      </button>
      <button
        type="submit"
        form="community-composer-form"
        class="btn btn-primary"
        :disabled="mutation.busy.value || mutation.uncertain.value || uploading"
      >
        {{ mutation.busy.value ? t('common.loading') : t('community.composer.publish') }}
      </button>
    </template>
  </SideDrawer>
</template>

<style scoped>
.community-chip-wrap { display: flex; flex-wrap: wrap; gap: .375rem; }
.community-textarea { min-block-size: 7rem; resize: vertical; }
.community-aid-box { padding: .875rem; background: var(--fill); box-shadow: none; }
.community-subhead { font-size: .9375rem; font-weight: 620; }
.community-two-col { display: grid; gap: .75rem; grid-template-columns: repeat(2, minmax(0, 1fr)); }
@media (max-width: 560px) { .community-two-col { grid-template-columns: 1fr; } }
.community-upload-row { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
.community-preview-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .5rem; }
.community-preview-item { position: relative; overflow: hidden; border-radius: var(--radius-sm); aspect-ratio: 1 / 1; background: var(--fill); }
.community-preview-item img { display: block; inline-size: 100%; block-size: 100%; object-fit: cover; }
.community-preview-rm { position: absolute; inset-block-start: .25rem; inset-inline-end: .25rem; min-inline-size: 28px; min-block-size: 28px; background: rgb(0 0 0 / .6); color: #fff; }
.community-check { display: inline-flex; align-items: center; gap: .5rem; font-size: .9375rem; cursor: pointer; }
</style>
