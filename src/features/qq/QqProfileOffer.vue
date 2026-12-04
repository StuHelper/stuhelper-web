<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useNow } from '../../shared/composables/clock'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { useQqBindingApi, type QqProfileOffer } from './api'

const props = defineProps<{
  open: boolean
  offer: QqProfileOffer
  busy: boolean
  retryable: boolean
  error: string
  unavailable: boolean
}>()
const emit = defineEmits<{ close: []; apply: [nickname: boolean, avatar: boolean]; retry: [] }>()
const { t } = useI18n()
const api = useQqBindingApi()
const now = useNow(1000, () => props.open)
const expired = computed(() => props.unavailable || !(Date.parse(props.offer.expires_at) > now.value))
const nickname = ref(false)
const avatar = ref(false)
const preview = ref('')
const ready = ref(false)
const previewError = ref(false)
const previewLoading = ref(false)
const stop = new AbortController()
const locked = computed(() => props.busy || props.retryable)

function discardPreview() {
  if (preview.value) URL.revokeObjectURL(preview.value)
  preview.value = ''
  ready.value = false
  avatar.value = false
}
function failPreview() {
  discardPreview()
  previewError.value = true
}
async function loadAvatar() {
  if (expired.value || previewLoading.value || !props.offer.avatar_available) return
  previewLoading.value = true
  previewError.value = false
  try {
    const image = await api.previewProfileAvatar(props.offer.token, stop.signal)
    if (!stop.signal.aborted && props.open) preview.value = URL.createObjectURL(image)
  } catch {
    if (!stop.signal.aborted) failPreview()
  } finally { previewLoading.value = false }
}

onMounted(() => { void loadAvatar() })
onScopeDispose(() => { stop.abort(); discardPreview() })

function close() {
  if (!locked.value) emit('close')
}
function submit() {
  if (props.busy) return
  if (props.retryable) emit('retry')
  else if (!expired.value && (nickname.value || (avatar.value && ready.value))) emit('apply', nickname.value, avatar.value && ready.value)
}
</script>

<template>
  <SheetDialog
    :open="open"
    :title="t('qq.profileAdoption.title')"
    :description="t('qq.profileAdoption.description')"
    @close="close"
  >
    <form
      class="stack"
      @submit.prevent="submit"
    >
      <fieldset
        v-if="!expired"
        class="offer-fields stack"
        :disabled="locked"
      >
        <label
          v-if="offer.nickname"
          class="offer-choice"
        >
          <input
            v-model="nickname"
            type="checkbox"
          >
          <span>{{ t('qq.profileAdoption.nickname') }}<bdi>{{ offer.nickname }}</bdi></span>
        </label>
        <div
          v-if="offer.avatar_available"
          class="stack-sm"
        >
          <label class="offer-choice">
            <input
              v-model="avatar"
              type="checkbox"
              :disabled="!ready"
            >
            <span>{{ t('qq.profileAdoption.avatar') }}</span>
            <img
              v-if="preview"
              class="avatar"
              :src="preview"
              alt=""
              @load="ready = true"
              @error="failPreview"
            >
          </label>
          <p
            v-if="previewLoading"
            role="status"
            class="muted small"
          >
            {{ t('common.loading') }}
          </p>
          <div
            v-if="previewError"
            class="row-between"
          >
            <p class="muted small">
              {{ t('qq.profileAdoption.previewFailed') }}
            </p>
            <button
              class="btn btn-sm"
              type="button"
              @click="loadAvatar"
            >
              {{ t('common.retry') }}
            </button>
          </div>
        </div>
      </fieldset>
      <p
        v-if="error || expired"
        role="alert"
        class="notice notice-warning small"
      >
        {{ error || t('qq.profileAdoption.expired') }}
      </p>
      <div class="form-actions">
        <button
          class="btn"
          type="button"
          :disabled="locked"
          @click="close"
        >
          {{ t('qq.profileAdoption.skip') }}
        </button>
        <button
          v-if="!expired || retryable"
          class="btn btn-primary"
          type="submit"
          :disabled="busy || (!retryable && !nickname && !avatar)"
        >
          {{ t(retryable ? 'common.retryOriginal' : 'qq.profileAdoption.apply') }}
        </button>
      </div>
    </form>
  </SheetDialog>
</template>

<style scoped>
.offer-fields { border: 0; padding: 0; margin: 0; min-inline-size: 0; }
.offer-choice { display: flex; align-items: center; gap: .75rem; min-block-size: 3rem; padding: .625rem; border: 1px solid var(--separator); border-radius: var(--radius); }
.offer-choice input { flex: none; }
.offer-choice span { flex: 1; min-inline-size: 0; overflow-wrap: anywhere; }
.offer-choice bdi { display: block; font-weight: 600; }
</style>
