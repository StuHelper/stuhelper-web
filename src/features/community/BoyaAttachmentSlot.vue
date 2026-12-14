<script setup lang="ts">
import { Trash2, Upload } from 'lucide-vue-next'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from '../../shared/ui/toast'
import QrCodeImage from './QrCodeImage.vue'
import type { SlotAttachment, SlotName } from './boyaAttachments'

withDefaults(defineProps<{ stage: SlotName; title: string; attachment: SlotAttachment | null; busy: boolean; canUploadMedia?: boolean }>(), { canUploadMedia: true })
const emit = defineEmits<{ clear: []; select: [event: Event] }>()
const { t } = useI18n()
const input = ref<HTMLInputElement>()

async function copyQrPayload(payload: string) {
  if (!payload) return
  try {
    await navigator.clipboard.writeText(payload)
    toast(t('community.boya.copiedToast'))
  } catch {
    toast(t('community.boya.copyFailed'))
  }
}
</script>

<template>
  <div
    class="boya-slot-box stack-sm"
    :data-slot="stage"
  >
    <div class="row-between">
      <span class="boya-slot-title">{{ title }}</span>
      <button
        v-if="attachment"
        type="button"
        class="btn btn-sm btn-ghost"
        :data-clear-slot="stage"
        :aria-label="t('common.remove')"
        @click="emit('clear')"
      >
        <Trash2
          class="inline-ico"
          aria-hidden="true"
        />
      </button>
    </div>
    <input
      ref="input"
      :data-slot-input="stage"
      type="file"
      accept="image/*"
      hidden
      @change="emit('select', $event)"
    >
    <div
      v-if="!attachment"
      class="boya-upload-row"
    >
      <button
        type="button"
        class="btn btn-sm btn-primary"
        :disabled="busy"
        @click="input?.click()"
      >
        <Upload
          class="inline-ico"
          aria-hidden="true"
        /> {{ t('community.boya.uploadSlotAction') }}
      </button>
    </div>
    <div
      v-else-if="attachment.kind === 'qr'"
      class="boya-slot-preview stack-sm"
    >
      <span class="community-tag community-tag-attendance">{{ t('community.boya.qrAutoDecodedBadge') }}</span>
      <QrCodeImage
        :payload="attachment.qrPayload"
        :alt="title"
        compact
      />
      <div class="boya-qr-payload-row">
        <span class="subtle small">{{ t('community.boya.qrPayloadLabel') }}</span>
        <button
          type="button"
          class="boya-qr-payload-link"
          data-copy-qr-payload
          @click="copyQrPayload(attachment.qrPayload)"
        >
          {{ attachment.qrPayload }}
        </button>
      </div>
    </div>
    <div
      v-else
      class="boya-slot-preview stack-sm"
    >
      <div class="boya-preview-item">
        <img
          :src="attachment.preview"
          :alt="attachment.name"
        >
      </div>
      <p
        v-if="!attachment.fromMiniProgram && canUploadMedia"
        class="boya-not-qr-hint"
      >
        {{ t('community.boya.qrNotDetectedHint') }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.boya-slot-box { padding: .5rem 0 0; border-block-start: .5px solid var(--separator); background: transparent; border-radius: 0; }
.boya-slot-title { font-size: .8125rem; font-weight: 620; }
.boya-upload-row { display: flex; flex-wrap: wrap; gap: .5rem; }
.boya-slot-preview { align-items: flex-start; }
.boya-preview-item { inline-size: 7rem; block-size: 7rem; overflow: hidden; border-radius: var(--radius-sm); background: var(--fill); }
.boya-preview-item img { display: block; inline-size: 100%; block-size: 100%; object-fit: cover; }
.community-tag { display: inline-flex; align-items: center; gap: .25rem; padding: .125rem .625rem; border-radius: var(--pill); background: var(--fill); color: var(--label-2); font-size: .75rem; font-weight: 600; }
.community-tag-attendance { background: var(--info-soft); color: var(--info); }
.inline-ico { inline-size: .875rem; block-size: .875rem; vertical-align: middle; }
.boya-qr-payload-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: .125rem; line-height: 1.45; }
.boya-qr-payload-link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-size: .8125rem;
  text-decoration: underline;
  word-break: break-all;
  text-align: start;
  cursor: pointer;
}
.boya-not-qr-hint { margin: 0; font-size: .8125rem; line-height: 1.5; color: var(--label-2); }
</style>
