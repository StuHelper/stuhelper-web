<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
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
const src = computed(() => props.refId ? mediaReferenceUrl(props.refId) : '')
const label = computed(() => props.alt || t('community.imageAlt'))
const open = ref(false)
const failed = ref(false)
const loaded = ref(false)

function reset() {
  open.value = false
  failed.value = false
  loaded.value = false
}

watch(src, reset)

function onImageError() {
  open.value = false
  failed.value = true
}

function onClickThumb() {
  if (failed.value) reset()
  else if (loaded.value) open.value = true
}
</script>

<template>
  <button
    class="community-thumb"
    :class="{ compact, failed }"
    type="button"
    :aria-label="failed ? t('common.retry') : t('community.previewImage')"
    :aria-busy="!loaded && !failed ? true : undefined"
    @click.stop="onClickThumb"
  >
    <img
      v-if="src && !failed"
      :key="src"
      loading="lazy"
      :src="src"
      :alt="label"
      decoding="async"
      @load="loaded = true"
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
    :open="open"
    :title="label"
    wide
    @close="open = false"
  >
    <div class="community-lightbox">
      <img
        :src="src"
        :alt="label"
        @error="onImageError"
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
