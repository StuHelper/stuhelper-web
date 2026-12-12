<script setup lang="ts">
import { computed, ref } from 'vue'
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
const open = ref(false)
const src = computed(() => mediaReferenceUrl(props.refId))
const label = computed(() => props.alt || t('community.imageAlt'))
</script>

<template>
  <button
    class="community-thumb"
    :class="{ compact }"
    type="button"
    :aria-label="t('community.previewImage')"
    @click.stop="open = true"
  >
    <img
      :src="src"
      :alt="label"
      loading="lazy"
    >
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
.community-thumb:hover { transform: scale(1.02); }
.community-thumb img { display: block; inline-size: 100%; block-size: 100%; object-fit: cover; }
.community-lightbox { display: grid; place-items: center; }
.community-lightbox img { max-inline-size: 100%; max-block-size: 72dvh; border-radius: var(--radius-sm); object-fit: contain; }
</style>
