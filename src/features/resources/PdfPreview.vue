<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { AnnotationMode, getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { useFormat } from '../../app/i18n'

const props = defineProps<{ file: Blob; filename: string; fullscreenTarget?: HTMLElement }>()
const { t } = useI18n()
const format = useFormat()
const pdf = shallowRef<PDFDocumentProxy>()
const page = ref(1)
const surface = ref<HTMLCanvasElement>()
const painted = ref(false)
const failed = ref(false)

GlobalWorkerOptions.workerSrc = workerUrl

watch(() => props.file, async (file, _, cleanup) => {
  pdf.value = undefined
  page.value = 1
  failed.value = painted.value = false
  let active = true
  let loading: ReturnType<typeof getDocument> | undefined
  cleanup(() => {
    active = false
    void loading?.destroy()
  })
  try {
    const data = new Uint8Array(await file.arrayBuffer())
    if (!active) return
    loading = getDocument({ data, maxImageSize: 32_000_000, canvasMaxAreaInBytes: 16 * 1024 * 1024, stopAtErrors: true })
    const document = await loading.promise
    if (active) pdf.value = document
  } catch {
    if (active) failed.value = true
  }
}, { immediate: true })

watch([pdf, page, surface], async ([document, number, canvas], _, cleanup) => {
  if (!document || !canvas) return
  painted.value = failed.value = false
  let active = true
  let drawing: RenderTask | undefined
  cleanup(() => {
    active = false
    drawing?.cancel()
    canvas.width = canvas.height = 0
  })
  try {
    const sheet = await document.getPage(number)
    if (!active) return
    const { width, height } = sheet.getViewport({ scale: 1 })
    const viewport = sheet.getViewport({ scale: Math.min(2, 1600 / Math.max(width, height)) })
    canvas.width = Math.max(1, Math.floor(viewport.width))
    canvas.height = Math.max(1, Math.floor(viewport.height))
    drawing = sheet.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE })
    await drawing.promise
    if (active) painted.value = true
  } catch {
    if (active) failed.value = true
  }
}, { flush: 'post' })
</script>

<template>
  <Teleport
    :to="fullscreenTarget ?? 'body'"
    :disabled="!fullscreenTarget"
  >
    <div
      class="pdf-preview stack-sm"
      :aria-busy="!painted && !failed"
    >
      <p
        v-if="failed"
        role="alert"
        class="notice notice-error"
      >
        {{ t('resources.detail.pdfFailed') }}
      </p>
      <p
        v-else-if="!painted"
        class="subtle"
      >
        {{ t('common.loading') }}
      </p>
      <canvas
        v-show="painted"
        :key="page"
        ref="surface"
        role="img"
        :aria-label="filename"
      />
      <div
        v-if="pdf"
        class="row"
      >
        <button
          type="button"
          class="btn btn-sm"
          :disabled="page <= 1"
          @click="page--"
        >
          {{ t('resources.detail.previousPage') }}
        </button>
        <span role="status">{{ t('resources.detail.pdfPage', { page: format.number(page), total: format.number(pdf.numPages) }) }}</span>
        <button
          type="button"
          class="btn btn-sm"
          :disabled="page >= pdf.numPages"
          @click="page++"
        >
          {{ t('common.next') }}
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.pdf-preview { min-inline-size: 0; }
.pdf-preview canvas { display: block; margin-inline: auto; max-inline-size: 100%; max-block-size: 72dvh; object-fit: contain; }
.pdf-preview .row { flex-wrap: wrap; justify-content: center; }
</style>
