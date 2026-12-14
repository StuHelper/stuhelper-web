<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useScopedQuery } from '../../shared/composables/async'
import { useInView } from '../../shared/composables/inView'
import { queryKeys, staleTimes } from '../../shared/query'
import { useHttp } from '../../shared/session'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { mediaReferenceUrl } from './api'

const props = withDefaults(defineProps<{
  refId: string
  alt?: string
  compact?: boolean
}>(), {
  alt: '',
  compact: false,
})

const { t } = useI18n()
const http = useHttp()
const frame = ref<HTMLElement>()
const seen = useInView(frame)
const open = ref(false)
const decodeFailed = ref(false)
const objectUrl = ref('')

const media = useScopedQuery<Blob>(
  (scope) => queryKeys.community.media(scope, props.refId),
  (signal) => http.blob(mediaReferenceUrl(props.refId), 16 << 20, { signal }),
  {
    enabled: () => Boolean(seen.value && props.refId),
    staleTime: staleTimes.feed,
    gcTime: staleTimes.feed,
  },
)

function releaseObjectUrl() {
  if (objectUrl.value) {
    URL.revokeObjectURL(objectUrl.value)
    objectUrl.value = ''
  }
}

watch(
  () => props.refId,
  () => {
    open.value = false
    decodeFailed.value = false
  },
)

watch(
  () => media.data.value,
  (blob) => {
    releaseObjectUrl()
    decodeFailed.value = false
    if (blob) {
      objectUrl.value = URL.createObjectURL(blob)
    }
  },
  { immediate: true },
)

onBeforeUnmount(releaseObjectUrl)

const failed = computed(() => decodeFailed.value || media.status.value === 'error')
const label = computed(() => props.alt || t('community.imageAlt'))

function onImageError() {
  releaseObjectUrl()
  decodeFailed.value = true
}

function onClickThumb() {
  if (failed.value) {
    decodeFailed.value = false
    void media.reload()
    return
  }
  if (objectUrl.value) {
    open.value = true
  }
}
</script>

<template>
  <button
    ref="frame"
    class="community-thumb"
    :class="{ compact, failed }"
    type="button"
    :aria-label="failed ? t('common.retry') : t('community.previewImage')"
    :aria-busy="!objectUrl && !failed ? true : undefined"
    @click.stop="onClickThumb"
  >
    <img
      v-if="objectUrl"
      :src="objectUrl"
      :alt="label"
      decoding="async"
      @error="onImageError"
    >
    <span
      v-else
      class="community-thumb-slot"
    >
      {{ failed ? t('community.imageLoadFailed') : '' }}
    </span>
  </button>
  <SheetDialog
    :open="open && Boolean(objectUrl)"
    :title="label"
    wide
    @close="open = false"
  >
    <div class="community-lightbox">
      <img
        v-if="objectUrl"
        :src="objectUrl"
        :alt="label"
      >
    </div>
  </SheetDialog>
</template>

<style scoped>
.community-thumb {
  display: block;
  overflow: hidden;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: var(--fill);
  cursor: zoom-in;
  aspect-ratio: 4 / 3;
  inline-size: 100%;
  transition: transform .25s var(--spring);
}
.community-thumb.compact { max-inline-size: 7.5rem; aspect-ratio: 1 / 1; }
.community-thumb.failed { cursor: pointer; }
.community-thumb:hover { transform: scale(1.02); }
.community-thumb img { display: block; inline-size: 100%; block-size: 100%; object-fit: cover; }
.community-thumb-slot {
  display: flex;
  align-items: center;
  justify-content: center;
  inline-size: 100%;
  block-size: 100%;
  padding: .5rem;
  color: var(--label-3);
  font-size: .75rem;
  text-align: center;
}
.community-lightbox { display: grid; place-items: center; }
.community-lightbox img { max-inline-size: 100%; max-block-size: 72dvh; border-radius: var(--radius-sm); object-fit: contain; }
</style>
