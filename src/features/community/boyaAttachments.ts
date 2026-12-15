import { computed, onScopeDispose, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorCode } from '../../shared/api/errors'
import { feature, useCapabilities } from '../../shared/capabilities'
import { useRequestScope } from '../../shared/composables/async'
import { useSdk } from '../../shared/session'
import { useErrorText } from '../../shared/ui/messages'
import { toast } from '../../shared/ui/toast'
import { useCampusId } from '../account/access'
import {
  allowedCommunityImageTypes,
  boyaMaterialPurpose,
  uploadCommunityImage,
  UploadMediaSession,
  useCommunityApi,
  type BoyaQrAttachment,
} from './api'
import { MAX_BOYA_RAW_FILE_BYTES, processBoyaAttachment } from './qrMedia'

type QrCodeType = 'qr' | 'miniprogram'
export type SlotName = 'check_in' | 'check_out'
export type SlotAttachment =
  | { kind: 'qr'; qrPayload: string }
  | { kind: 'image'; id: string; preview: string; name: string; fromMiniProgram?: boolean }

export function toRequestAttachment(slot: SlotAttachment | null): BoyaQrAttachment | undefined {
  if (!slot) return undefined
  return slot.kind === 'qr' ? { qr_payload: slot.qrPayload } : { image: slot.id }
}

export function useBoyaAttachments() {
  const { t } = useI18n()
  const api = useCommunityApi()
  const campusId = useCampusId()
  const errorText = useErrorText()
  const sdk = useSdk()
  const capabilities = useCapabilities()
  const canUploadMedia = computed(() => capabilities.has(feature.mediaFiles))
  const work = useRequestScope()
  const qrCodeType = ref<QrCodeType>('qr')
  const checkInSlot = ref<SlotAttachment | null>(null)
  const checkOutSlot = ref<SlotAttachment | null>(null)
  const uploadingSlot = ref<'' | SlotName>('')
  const uploadError = ref('')
  const hasDecodedQr = computed(() => checkInSlot.value?.kind === 'qr' || checkOutSlot.value?.kind === 'qr')
  const pendingUploads: Partial<Record<SlotName, { fingerprint: string; session: UploadMediaSession }>> = {}

  function selectQrCodeType(next: QrCodeType) {
    if (next === 'miniprogram' && hasDecodedQr.value) return
    qrCodeType.value = next
  }

  function clearSlot(slot: SlotName) {
    if (uploadingSlot.value === slot) {
      work.cancel()
      uploadingSlot.value = ''
    }
    delete pendingUploads[slot]
    const target = slot === 'check_in' ? checkInSlot : checkOutSlot
    if (target.value?.kind === 'image') {
      URL.revokeObjectURL(target.value.preview)
    }
    target.value = null
  }

  watch(campusId, (next, prev) => {
    if (next === prev) return
    work.cancel()
    uploadingSlot.value = ''
    uploadError.value = ''
    clearSlot('check_in')
    clearSlot('check_out')
  })

  async function onSelectSlotFile(slot: SlotName, event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file || uploadingSlot.value) return
    if (file.size > MAX_BOYA_RAW_FILE_BYTES) {
      uploadError.value = t('community.imageTooLarge')
      return
    }
    const signal = work.start()
    let preview = ''
    let decoding = true
    uploadError.value = ''
    uploadingSlot.value = slot
    try {
      const startedAsMiniProgram = qrCodeType.value === 'miniprogram'
      const processed = startedAsMiniProgram
        ? await processBoyaAttachment(file, { signal })
        : await processBoyaAttachment(file, {
          signal,
          serverDecode: async (blob, decodeSignal) => {
            try {
              const res = await api.decodeBoyaQrCode(campusId.value, blob, decodeSignal ?? signal)
              return res.matched && res.qr_payload ? res.qr_payload : null
            } catch (err) {
              if (signal.aborted || decodeSignal?.aborted) throw err
              return null
            }
          },
        })
      decoding = false
      if (processed.kind === 'image') preview = processed.previewUrl
      if (signal.aborted) return
      if (processed.kind === 'qr') {
        delete pendingUploads[slot]
        if (startedAsMiniProgram) {
          qrCodeType.value = 'qr'
        }
        const val: SlotAttachment = { kind: 'qr', qrPayload: processed.qrPayload }
        if (slot === 'check_in') checkInSlot.value = val
        else checkOutSlot.value = val
        toast(t(startedAsMiniProgram ? 'community.boya.switchedToQrToast' : 'community.boya.qrAutoDecodedBadge'))
        return
      }
      if (!canUploadMedia.value) {
        delete pendingUploads[slot]
        uploadError.value = errorText('unavailable')
        return
      }
      if (!allowedCommunityImageTypes.includes(processed.file.type as (typeof allowedCommunityImageTypes)[number])) {
        uploadError.value = t('community.composer.imageType')
        return
      }
      const versionId = await uploadCommunityImage(sdk.http, processed.file, boyaMaterialPurpose, {
        signal,
        keysForDigest(digest) {
          // Re-selection and compression can both create a new File for the same upload.
          const { name, type, size } = processed.file
          const fingerprint = `${name}\0${type}\0${size}\0${digest}`
          if (pendingUploads[slot]?.fingerprint !== fingerprint) {
            pendingUploads[slot] = { fingerprint, session: new UploadMediaSession() }
          }
          return pendingUploads[slot].session.keys
        },
      })
      if (signal.aborted) return
      delete pendingUploads[slot]
      preview = ''
      const val: SlotAttachment = {
        kind: 'image',
        id: versionId,
        preview: processed.previewUrl,
        name: processed.file.name,
        ...(startedAsMiniProgram ? { fromMiniProgram: true } : {}),
      }
      if (slot === 'check_in') checkInSlot.value = val
      else checkOutSlot.value = val
    } catch (error) {
      if (!signal.aborted) {
        const code = errorCode(error)
        uploadError.value = decoding && code === 'timeout' ? t('community.boya.qrTimeout') : errorText(code)
      }
    } finally {
      if (preview) URL.revokeObjectURL(preview)
      if (!signal.aborted) uploadingSlot.value = ''
    }
  }

  onScopeDispose(() => {
    clearSlot('check_in')
    clearSlot('check_out')
  })
  return {
    checkInSlot, checkOutSlot, uploadingSlot, uploadError, qrCodeType, hasDecodedQr, canUploadMedia,
    clearSlot, selectQrCodeType, onSelectSlotFile,
  }
}
