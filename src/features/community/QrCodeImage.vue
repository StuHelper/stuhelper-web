<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { QrCode } from 'lucide-vue-next'
import SheetDialog from '../../shared/ui/SheetDialog.vue'
import { renderQrDataUrl } from './qrMedia'

const props = withDefaults(defineProps<{
  payload: string
  alt?: string
  compact?: boolean
}>(), {
  alt: '',
  compact: false,
})

const { t } = useI18n()
const dataUrl = ref('')
const open = ref(false)
let renderSeq = 0

watch(
  () => props.payload,
  async (next) => {
    const token = ++renderSeq
    if (!next) {
      dataUrl.value = ''
      return
    }
    try {
      const url = await renderQrDataUrl(next)
      if (token === renderSeq) dataUrl.value = url
    } catch {
      if (token === renderSeq) dataUrl.value = ''
    }
  },
  { immediate: true },
)
</script>

<template>
  <button
    v-if="dataUrl"
    class="community-qr-card"
    :class="{ compact }"
    type="button"
    :aria-label="alt || t('community.boya.qrRegeneratedAlt')"
    @click.stop="open = true"
  >
    <img
      :src="dataUrl"
      :alt="alt || t('community.boya.qrRegeneratedAlt')"
    >
    <span class="community-qr-caption">
      <QrCode
        class="inline-ico"
        aria-hidden="true"
      />
      <span>{{ t('community.boya.qrRegeneratedBadge') }}</span>
    </span>
  </button>
  <SheetDialog
    :open="open"
    :title="alt || t('community.boya.qrRegeneratedAlt')"
    @close="open = false"
  >
    <div class="community-qr-lightbox stack-sm">
      <img
        v-if="dataUrl"
        :src="dataUrl"
        :alt="alt || t('community.boya.qrRegeneratedAlt')"
      >
      <p class="subtle small community-qr-raw">
        {{ payload }}
      </p>
    </div>
  </SheetDialog>
</template>

<style scoped>
.community-qr-card {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: .35rem;
  padding: .6rem;
  border: 1px solid var(--separator);
  border-radius: var(--radius-sm);
  background: var(--fill);
  cursor: zoom-in;
  color: inherit;
}
.community-qr-card img {
  inline-size: 9.5rem;
  block-size: 9.5rem;
  border-radius: .35rem;
  background: #ffffff;
}
.community-qr-card.compact img {
  inline-size: 7rem;
  block-size: 7rem;
}
.community-qr-caption {
  display: inline-flex;
  align-items: center;
  gap: .25rem;
  font-size: .75rem;
  color: var(--label-3);
}
.community-qr-lightbox {
  display: grid;
  place-items: center;
  text-align: center;
}
.community-qr-lightbox img {
  inline-size: min(18rem, 72vw);
  block-size: min(18rem, 72vw);
  border-radius: var(--radius-sm);
  background: #ffffff;
}
.community-qr-raw {
  word-break: break-all;
  max-inline-size: 26rem;
}
.inline-ico { inline-size: .875rem; block-size: .875rem; }
</style>
